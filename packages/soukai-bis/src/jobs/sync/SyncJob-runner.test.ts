import {
    SolidDocument,
    UnsuccessfulNetworkRequest,
    expandIRI,
    quadsToJsonLD,
    turtleToQuadsSync,
} from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer, fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import IndexedDBEngine from 'soukai-bis/engines/IndexedDBEngine';
import type InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import { setEngine } from 'soukai-bis/engines/state';
import JobCancelledError from 'soukai-bis/errors/JobCancelledError';
import JobFailedError from 'soukai-bis/errors/JobFailedError';
import TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import TypeRegistration from 'soukai-bis/models/interop/TypeRegistration';
import User from 'soukai-bis/testing/stubs/User';
import WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { containerTurtle } from 'soukai-bis/testing/utils/rdf';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import {
    restoreError,
    restoreSyncConflict,
    restoreSyncJobEvent,
    restoreSyncJobResult,
    serializeError,
    serializeSyncJobConfig,
} from './serialization';
import SyncJob from './SyncJob';
import type { DocumentFailedEvent, ModelsRegisteredEvent, ResourceConflict } from './SyncJob';
import { runSerializedSyncJob } from './SyncJobRunner';
import type { SyncJobRunner, SyncJobRunnerContext } from './SyncJobRunner';
import {
    createLocalDocument,
    createUnsyncedDocument,
    fakeTypeIndex,
    setupSyncTest,
    syncFixture,
    tombstoneTurtle,
} from './testing/helpers';
import type { SyncTestContext } from './testing/helpers';
import CascadingMovie from './testing/stubs/CascadingMovie';

describe('SyncJob runner', () => {
    let localEngine: InMemoryEngine;
    let config: SyncTestContext['config'];
    let containerUrl: string;
    let documentUrl: string;

    const structuredCloneRunner: SyncJobRunner = {
        async run({ config, signal, emit, updateProgress, refreshLocalChanges }: SyncJobRunnerContext) {
            const result = structuredClone(
                await runSerializedSyncJob({
                    config: structuredClone(serializeSyncJobConfig(config)),
                    signal,
                    callbacks: {
                        createPublicTypeIndex: async () =>
                            structuredClone((await config.createPublicTypeIndex!()).serialize()),
                        createPrivateTypeIndex: async () =>
                            structuredClone((await config.createPrivateTypeIndex!()).serialize()),
                        resolveConflict: async (conflict) => {
                            const mainConflict = await restoreSyncConflict(structuredClone(conflict));

                            return structuredClone(await config.resolveConflict!(mainConflict));
                        },
                    },
                    onProgress: (progress) => updateProgress(progress),
                    onEvent: async (event) => {
                        const [restoredEvent, ...payload] = await restoreSyncJobEvent(structuredClone(event));

                        await emit(restoredEvent, ...(payload as [never]));
                    },
                    refreshLocalChanges: () => refreshLocalChanges(),
                }),
            );

            return restoreSyncJobResult(result);
        },
    };

    beforeEach(() => {
        ({ localEngine, config } = setupSyncTest());

        containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        documentUrl = fakeDocumentUrl({ containerUrl });
    });

    it('syncs documents and registers models in another context', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const privateTypeIndex = fakeTypeIndex(`${storageUrl}settings/privateTypeIndex`);
        const registeredEvents: ModelsRegisteredEvent[] = [];
        const progress: number[] = [];

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
        );

        const job = new SyncJob({
            ...config,
            privateTypeIndexes: [privateTypeIndex],
            applicationModels: [{ model: User, registration: true }],
            runner: structuredCloneRunner,
        });

        job.listeners.add({
            onUpdated: (value) => progress.push(value),
            onModelsRegistered: (event) => registeredEvents.push(event),
        });

        // Act
        await job.process();

        // Assert
        const [registeredEvent] = registeredEvents;

        expect(registeredEvents).toHaveLength(1);
        expect(registeredEvent?.typeIndex).not.toBe(privateTypeIndex);
        expect(registeredEvent?.typeIndex).toBeInstanceOf(TypeIndex);
        expect(registeredEvent?.typeIndex.url).toEqual(privateTypeIndex.url);
        expect(registeredEvent?.typeIndex.registrations?.map((registration) => registration.instanceContainer)).toEqual(
            [containerUrl],
        );
        expect(registeredEvent?.models).toEqual([User]);
        expect(FakeServer.getRequest('PATCH', privateTypeIndex.requireUrl())?.body).toEqualSparql(
            syncFixture('register-container.sparql', { containerUrl }),
        );
        expect(Array.from(job.syncedDocumentUrls)).toContain(documentUrl);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
        expect(job.progress).toEqual(1);
        expect(progress.at(-1)).toEqual(1);
    });

    it('resolves conflicts in the main context', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const movieUrl = `${documentUrl}#it`;
        const resolveConflict = vi.fn(async (_: ResourceConflict) => 'delete' as const);
        const runnerSpy = vi.spyOn(structuredCloneRunner, 'run');

        vi.setSystemTime(new Date('2022-01-01T00:00:00.000Z'));

        const registration = new TypeRegistration(
            {
                url: `${storageUrl}settings/privateTypeIndex#movies`,
                instanceContainer: containerUrl,
                forClass: [expandIRI('schema:Movie')],
            },
            { exists: true },
        );

        registration.cleanDirty();
        config.privateTypeIndexes = [fakeTypeIndex(`${storageUrl}settings/privateTypeIndex`, [registration])];

        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(
            documentUrl,
            FakeResponse.success(tombstoneTurtle(movieUrl, '2021-06-01T00:00:00.000Z'), {
                'Last-Modified': new Date('2021-06-01').toUTCString(),
            }),
        );

        await createLocalDocument(localEngine, documentUrl, syncFixture('movie-watched.ttl', { documentUrl }), {
            [`${documentUrl}#action`]: { createdAt: new Date() },
        });

        // Act
        await new SyncJob({
            ...config,
            applicationModels: [
                { model: CascadingMovie, registration: true },
                { model: WatchAction, registration: false },
            ],
            resolveConflict,
            runner: structuredCloneRunner,
        }).process();

        // Assert
        const conflict = resolveConflict.mock.calls[0]?.[0];

        expect(runnerSpy).toHaveBeenCalledTimes(1);
        expect(resolveConflict).toHaveBeenCalledTimes(1);
        expect(conflict?.type).toEqual('resource-deleted-remotely');
        expect(conflict?.resourceUrl).toEqual(movieUrl);
        expect(conflict?.model).toBeInstanceOf(CascadingMovie);
        expect(conflict?.model?.url).toEqual(movieUrl);
        expect(conflict?.localDocument).toBeInstanceOf(SolidDocument);
        expect(conflict?.localDocument.contains(movieUrl)).toBe(true);
        expect(conflict?.remoteDocument.contains(`${movieUrl}-tombstone`)).toBe(true);
        expect((await localEngine.readDocument(documentUrl, { includeEmptyDocuments: true })).getQuads()).toHaveLength(
            0,
        );
    });

    it('reports failures with their causes', async () => {
        // Arrange
        const failures: DocumentFailedEvent[] = [];
        const sourceUrl = 'https://other-pod.com/movies/';

        FakeServer.respond(sourceUrl, FakeResponse.internalServerError());

        const job = new SyncJob({
            ...config,
            applicationModels: [{ model: User, registration: true }],
            sources: [{ containerUrl: sourceUrl, models: [User] }],
            maxExternalErrors: 1,
            runner: structuredCloneRunner,
        });

        job.listeners.add({ onDocumentFailed: (event) => failures.push(event) });
        job.completed.catch(() => null);

        // Act
        const error = await job.process().catch((syncError: unknown) => syncError);

        // Assert
        expect(failures).toHaveLength(1);
        expect(failures[0]).toMatchObject({ url: sourceUrl, isExternal: true });
        expect(failures[0]?.error).toBeInstanceOf(Error);
        expect(job.failedDocuments).toEqual(new Map([[sourceUrl, [failures[0]?.error]]]));

        expect(error).toBeInstanceOf(JobFailedError);
        const restoredError = error as JobFailedError;

        expect(restoredError.message).toContain('Too many external errors');
        expect(restoredError.cause).toBeInstanceOf(AggregateError);
        expect((restoredError.cause as AggregateError).errors.map(({ message }: Error) => message)).toEqual([
            (failures[0]?.error as Error | undefined)?.message,
        ]);
    });

    it('preserves cancellation results and network response metadata across contexts', () => {
        // Arrange
        const result = { syncedDocumentUrls: new Set([documentUrl]) };
        const response = new Response('Unavailable', { status: 503, headers: { 'Retry-After': '10' } });

        // Act
        const cancelled = restoreError(structuredClone(serializeError(new JobCancelledError(result))));
        const network = restoreError(structuredClone(serializeError(new UnsuccessfulNetworkRequest(response))));
        const unknown = restoreError(structuredClone(serializeError(new Error('Unknown'))));

        // Assert
        expect(cancelled).toBeInstanceOf(JobCancelledError);
        expect(cancelled).toMatchObject({ result });
        expect(network).toBeInstanceOf(UnsuccessfulNetworkRequest);
        expect((network as UnsuccessfulNetworkRequest).response.status).toBe(503);
        expect((network as UnsuccessfulNetworkRequest).response.headers.get('retry-after')).toBe('10');
        expect(unknown.constructor).toBe(Error);
        expect(unknown.message).toBe('Unknown');
    });

    it('reads documents in new containers while the runner is working', async () => {
        // Arrange
        const mainEngine = new IndexedDBEngine();
        const runnerEngine = new IndexedDBEngine();
        const runner: SyncJobRunner = {
            async run({ emit }) {
                await runnerEngine.createDocument(
                    documentUrl,
                    turtleToQuadsSync(syncFixture('person.ttl', { documentUrl })),
                );
                await emit('onDocumentUpdated', documentUrl);

                return { cancelled: false, syncedDocumentUrls: [documentUrl], syncedFileUrls: [] };
            },
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });
        const readDocuments: SolidDocument[] = [];

        setEngine(mainEngine);

        try {
            expect(await mainEngine.getContainerUrls()).toEqual([]);

            job.listeners.add({
                onDocumentUpdated: async (url) => readDocuments.push(await mainEngine.readDocument(url)),
            });

            // Act
            await job.process();

            // Assert
            expect(readDocuments.map((document) => document.url)).toEqual([documentUrl]);
            expect(job.progress).toEqual(1);
        } finally {
            await mainEngine.clear();
        }
    });

    it('creates public and private type indexes in the main context', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const movieContainerUrl = fakeContainerUrl({ baseUrl: storageUrl });
        const movieDocumentUrl = fakeDocumentUrl({ containerUrl: movieContainerUrl });
        const publicTypeIndex = fakeTypeIndex(`${storageUrl}settings/publicTypeIndex`);
        const privateTypeIndex = fakeTypeIndex(`${storageUrl}settings/privateTypeIndex`);
        const createPublicTypeIndex = vi.fn(async () => publicTypeIndex);
        const createPrivateTypeIndex = vi.fn(async () => privateTypeIndex);
        const registeredEvents: ModelsRegisteredEvent[] = [];

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.success());
        FakeServer.respondOnce(movieDocumentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(movieDocumentUrl, FakeResponse.success());
        FakeServer.respond(movieContainerUrl, FakeResponse.success(undefined, { Link: '<.acl>; rel="acl"' }));
        FakeServer.respondWith(`${movieContainerUrl}.acl`, (request) =>
            request.method === 'GET'
                ? FakeResponse.success(`
                    @prefix acl: <http://www.w3.org/ns/auth/acl#>.

                    <#owner>
                        a acl:Authorization;
                        acl:agent <${config.userProfile.webId}>;
                        acl:accessTo <./>;
                        acl:default <./>;
                        acl:mode acl:Read, acl:Write, acl:Control.
                `)
                : FakeResponse.success(),
        );

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
        );
        await createUnsyncedDocument(
            localEngine,
            movieDocumentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie-watched.ttl', { documentUrl: movieDocumentUrl }))),
        );

        const job = new SyncJob({
            ...config,
            publicTypeIndexes: [],
            privateTypeIndexes: [],
            createPublicTypeIndex,
            createPrivateTypeIndex,
            applicationModels: [
                { model: User, registration: true },
                { model: CascadingMovie, registration: { public: true } },
            ],
            runner: structuredCloneRunner,
        });

        job.listeners.add({ onModelsRegistered: (event) => registeredEvents.push(event) });

        // Act
        await job.process();

        // Assert
        expect(createPublicTypeIndex).toHaveBeenCalledOnce();
        expect(createPrivateTypeIndex).toHaveBeenCalledOnce();
        expect(
            registeredEvents.map((event) => event.typeIndex.requireUrl()).sort((a, b) => a.localeCompare(b)),
        ).toEqual([privateTypeIndex.url, publicTypeIndex.url]);
    });

    it('notifies main-context listeners of pending changes before the runner finishes', async () => {
        // Arrange
        const mainEngine = new IndexedDBEngine();
        const runnerEngine = new IndexedDBEngine();
        const changesCounts: number[] = [];
        const runner: SyncJobRunner = {
            async run({ refreshLocalChanges }) {
                await runnerEngine.deleteDocument(documentUrl);
                await refreshLocalChanges();

                expect(changesCounts).toEqual([1, 0]);

                return { cancelled: false, syncedDocumentUrls: [documentUrl], syncedFileUrls: [] };
            },
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });

        setEngine(mainEngine);
        mainEngine.listeners.add({
            onLocalChangesUpdated: async () => changesCounts.push((await mainEngine.getLocalChangesets()).length),
        });

        try {
            await createUnsyncedDocument(
                mainEngine,
                documentUrl,
                await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
            );
            job.completed.catch(() => null);

            // Act
            await job.process();

            // Assert
            expect(changesCounts).toEqual([1, 0, 0]);
        } finally {
            await mainEngine.clear();
        }
    });

    it('forwards cancellations requested before the runner starts', async () => {
        // Arrange
        const runner: SyncJobRunner = {
            run: ({ signal }) =>
                new Promise((resolve) => {
                    const finish = () =>
                        resolve({ cancelled: true, syncedDocumentUrls: [documentUrl], syncedFileUrls: [] });

                    if (signal.aborted) {
                        finish();

                        return;
                    }

                    signal.addEventListener('abort', finish);
                }),
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });

        // Act
        const processing = job.process();
        const cancelling = job.cancel();
        const result = await processing;

        await cancelling;

        // Assert
        expect(job.cancelled).toBe(true);
        expect(Array.from(result.syncedDocumentUrls)).toEqual([documentUrl]);
    });

    it('resolves cancel() when a custom runner rejects with JobCancelledError', async () => {
        // Arrange
        const runner: SyncJobRunner = {
            run: ({ signal }) =>
                new Promise((_, reject) => {
                    const rejectCancelled = () =>
                        reject(new JobCancelledError({ syncedDocumentUrls: new Set([documentUrl]) }));

                    if (signal.aborted) {
                        rejectCancelled();

                        return;
                    }

                    signal.addEventListener('abort', rejectCancelled);
                }),
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });

        // Act
        const processing = job.process();
        const cancelling = job.cancel();
        const result = await processing;

        await cancelling;

        // Assert
        expect(job.cancelled).toBe(true);
        expect(Array.from(result.syncedDocumentUrls)).toEqual([documentUrl]);
    });

    it('resolves cancel() when a runner rejects with a regular error after abort', async () => {
        // Arrange
        const failure = new Error('Worker crashed');
        const runner: SyncJobRunner = {
            run: ({ signal }) =>
                new Promise((_, reject) => {
                    const fail = () => reject(failure);

                    if (signal.aborted) {
                        fail();

                        return;
                    }

                    signal.addEventListener('abort', fail);
                }),
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });

        job.completed.catch(() => null);

        // Act
        const processing = job.process().catch((error: unknown) => error);
        const cancelling = job.cancel();
        const [error] = await Promise.all([processing, cancelling]);

        // Assert
        expect(error).toBe(failure);
        expect(job.cancelled).toBe(false);
    });

    it('resolves all repeated cancel() calls during a runner job', async () => {
        // Arrange
        const runner: SyncJobRunner = {
            run: ({ signal }) =>
                new Promise((resolve) => {
                    const finish = () =>
                        resolve({ cancelled: true, syncedDocumentUrls: [documentUrl], syncedFileUrls: [] });

                    if (signal.aborted) {
                        finish();

                        return;
                    }

                    signal.addEventListener('abort', finish);
                }),
        };
        const job = new SyncJob({ ...config, applicationModels: [], runner });

        // Act
        const processing = job.process();
        const firstCancel = job.cancel();
        const secondCancel = job.cancel();
        const [result] = await Promise.all([processing, firstCancel, secondCancel]);

        // Assert
        expect(job.cancelled).toBe(true);
        expect(Array.from(result.syncedDocumentUrls)).toEqual([documentUrl]);
    });

    it('notifies refreshLocalChanges when runSerializedSyncJob updates local changes', async () => {
        // Arrange
        const refreshLocalChanges = vi.fn();

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
        );

        // Act
        const result = await runSerializedSyncJob({
            config: structuredClone(
                serializeSyncJobConfig({
                    ...config,
                    applicationModels: [{ model: User, registration: false }],
                }),
            ),
            refreshLocalChanges,
        });

        // Assert
        expect(result.error).toBeUndefined();
        expect(refreshLocalChanges).toHaveBeenCalled();
    });

    it('preserves synced file URLs when a later operation fails the job', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const imageUrl = `${containerUrl}image.jpg`;
        const failingDocumentUrl = fakeDocumentUrl({ containerUrl });
        const registration = new TypeRegistration(
            {
                url: `${storageUrl}settings/privateTypeIndex#people`,
                instanceContainer: containerUrl,
                forClass: [expandIRI('foaf:Person')],
            },
            { exists: true },
        );

        registration.cleanDirty();
        config.privateTypeIndexes = [fakeTypeIndex(`${storageUrl}settings/privateTypeIndex`, [registration])];

        FakeServer.respond(
            containerUrl,
            `
                ${containerTurtle([documentUrl, imageUrl])}
                <${imageUrl}> a <http://www.w3.org/ns/iana/media-types/image/jpeg#Resource> .
            `,
        );
        FakeServer.respond(documentUrl, syncFixture('person.ttl', { documentUrl }));
        FakeServer.respond(failingDocumentUrl, FakeResponse.internalServerError());

        await createUnsyncedDocument(
            localEngine,
            failingDocumentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl: failingDocumentUrl }))),
        );

        const job = new SyncJob({
            ...config,
            applicationModels: [{ model: User, registration: true, files: [{ strategy: 'container' }] }],
            maxErrors: 1,
            runner: structuredCloneRunner,
        });

        job.listeners.add({ onDocumentFailed: () => undefined });
        job.completed.catch(() => null);

        // Act
        const error = await job.process().catch((syncError: unknown) => syncError);

        // Assert
        expect(error).toBeInstanceOf(JobFailedError);
        expect(Array.from(job.syncedFileUrls)).toEqual([imageUrl]);
    });
});
