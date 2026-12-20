import { expandIRI, quadsToJsonLD, turtleToQuadsSync } from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer, fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import { arraySorted, urlRoute } from '@noeldemartin/utils';
import type InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import type TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import TypeRegistration from 'soukai-bis/models/interop/TypeRegistration';
import type { ModelConstructor } from 'soukai-bis/models/types';
import Movie from 'soukai-bis/testing/stubs/Movie';
import User from 'soukai-bis/testing/stubs/User';
import { containerTurtle } from 'soukai-bis/testing/utils/rdf';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import SyncJob from './SyncJob';
import type { DocumentFailedEvent, SyncJobResult } from './SyncJob';
import { createUnsyncedDocument, fakeTypeIndex, setupSyncTest, syncFixture } from './testing/helpers';
import type { SyncTestContext } from './testing/helpers';

describe('SyncJob sources', () => {
    let localEngine: InMemoryEngine;
    let typeIndex: TypeIndex;
    let config: SyncTestContext['config'];

    const otherStorageUrl = 'https://other-pod.com/';

    beforeEach(() => {
        ({ localEngine, typeIndex, config } = setupSyncTest());
    });

    it('pulls containers and instances without registering them', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const documentUrl = `${containerUrl}the-substance`;
        const instanceUrl = `${otherStorageUrl}people/alice#it`;
        const registeredModels: ModelConstructor[][] = [];

        FakeServer.respond(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respond(documentUrl, syncFixture('movie.ttl', { documentUrl }));
        FakeServer.respond(urlRoute(instanceUrl), syncFixture('person.ttl', { documentUrl: urlRoute(instanceUrl) }));

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [
                { model: Movie, registration: true },
                { model: User, registration: true },
            ],
            sources: [
                { containerUrl, models: [Movie] },
                { instanceUrl, models: [User] },
            ],
            onModelsRegistered: ({ models }) => registeredModels.push(models),
        });

        // Assert
        expect(await localEngine.readDocumentIfExists(documentUrl)).not.toBeNull();
        expect(await localEngine.readDocumentIfExists(urlRoute(instanceUrl))).not.toBeNull();
        expect(registeredModels).toEqual([]);
        expect(FakeServer.getRequests().every((request) => request.method === 'GET')).toBe(true);
    });

    it('pushes local documents in sources without registering them', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const documentUrl = `${containerUrl}the-substance`;
        const registeredModels: ModelConstructor[][] = [];

        FakeServer.respond(containerUrl, containerTurtle([]));
        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ containerUrl, models: [Movie] }],
            onModelsRegistered: ({ models }) => registeredModels.push(models),
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(FakeServer.getRequests().filter(({ method }) => method === 'PATCH')).toHaveLength(1);
        expect(registeredModels).toEqual([]);
        expect((await localEngine.getDocumentsLastModifiedAt())[documentUrl]).toBeInstanceOf(Date);
    });

    it.each([
        ['privately', true],
        ['publicly', { public: true }],
        ['as instances', { mode: 'instance' }],
    ] as const)('does not register container sources in the user storage %s', async (_, registration) => {
        // Arrange
        const containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        const documentUrl = `${containerUrl}the-substance`;
        const onModelsRegistered = vi.fn();
        const onModelsRegistrationFailed = vi.fn();

        FakeServer.respond(containerUrl, containerTurtle([]));
        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration }],
            sources: [{ containerUrl, models: [Movie] }],
            onModelsRegistered,
            onModelsRegistrationFailed,
        });

        // Assert
        expect(onModelsRegistered).not.toHaveBeenCalled();
        expect(onModelsRegistrationFailed).not.toHaveBeenCalled();
        expect(FakeServer.getRequests().filter(({ method }) => method === 'PATCH')).toHaveLength(1);
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(FakeServer.getRequests().filter(({ method }) => method === 'HEAD')).toHaveLength(0);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it('does not register instance sources in the user storage', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        const documentUrl = `${containerUrl}the-substance`;
        const onModelsRegistered = vi.fn();

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.created());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ instanceUrl: `${documentUrl}#it`, models: [Movie] }],
            onModelsRegistered,
        });

        // Assert
        expect(onModelsRegistered).not.toHaveBeenCalled();
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it.each([
        ['equal to', 'data/movies/'],
        ['containing', 'data/'],
    ])('registers model containers in sources %s them', async (_, sourcePath) => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const sourceUrl = `${storageUrl}${sourcePath}`;
        const modelContainerUrl = `${storageUrl}data/movies/`;
        const documentUrl = `${modelContainerUrl}the-substance`;
        const otherDocumentUrl = `${storageUrl}data/other/the-substance`;
        const registeredTypeIndex = fakeTypeIndex(`${storageUrl}settings/typeIndex`);
        const registeredModels: ModelConstructor[][] = [];

        FakeServer.respond(sourceUrl, containerTurtle([]));

        for (const url of [documentUrl, otherDocumentUrl]) {
            FakeServer.respondOnce(url, FakeResponse.notFound());
            FakeServer.respondOnce(url, FakeResponse.success());
        }

        for (const url of sourceUrl === modelContainerUrl ? [documentUrl] : [documentUrl, otherDocumentUrl]) {
            await createUnsyncedDocument(
                localEngine,
                url,
                await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie.ttl', { documentUrl: url }))),
            );
        }

        // Act
        await SyncJob.run({
            ...config,
            privateTypeIndexes: [registeredTypeIndex],
            applicationModels: [{ model: Movie, registration: { path: 'data/movies' } }],
            sources: [{ containerUrl: sourceUrl, models: [Movie] }],
            onModelsRegistered: ({ models }) => registeredModels.push(models),
        });

        // Assert
        const registrationUpdate = FakeServer.getRequest('PATCH', registeredTypeIndex.requireUrl())?.body;

        expect(registeredModels).toEqual([[Movie]]);
        expect(registrationUpdate).toContain(`<${modelContainerUrl}>`);
        expect(registrationUpdate).not.toContain('data/other/');
        expect(await localEngine.getDocumentsLocalChanges()).toEqual({});
    });

    it('does not push local documents in failed sources in the user storage', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        const documentUrl = `${containerUrl}the-substance`;

        FakeServer.respond(containerUrl, FakeResponse.internalServerError());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('movie.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ containerUrl, models: [Movie] }],
            onDocumentFailed: () => null,
        });

        // Assert
        expect(FakeServer.getRequests(documentUrl)).toHaveLength(0);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).not.toBeNull();
    });

    it('pushes instances missing remotely', async () => {
        // Arrange
        const instanceUrl = `${otherStorageUrl}people/alice#it`;
        const documentUrl = urlRoute(instanceUrl);

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.created());

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: User, registration: true }],
            sources: [{ instanceUrl, models: [User] }],
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it('pushes instances once', async () => {
        // Arrange
        const instanceUrl = `${otherStorageUrl}people/alice#it`;
        const documentUrl = urlRoute(instanceUrl);

        FakeServer.respond(documentUrl, syncFixture('person-missing-second-name.ttl', { documentUrl }));

        await createUnsyncedDocument(
            localEngine,
            documentUrl,
            await quadsToJsonLD(turtleToQuadsSync(syncFixture('person.ttl', { documentUrl }))),
        );

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: User, registration: true }],
            sources: [{ instanceUrl, models: [User] }],
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(FakeServer.getRequest('PATCH', documentUrl)?.body).toEqualSparql(syncFixture('add-second-name.sparql'));
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it('keeps syncing sources with failing documents', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const brokenDocumentUrl = `${containerUrl}broken`;
        const workingDocumentUrl = `${containerUrl}the-substance`;
        const failedDocuments: DocumentFailedEvent[] = [];
        let result: SyncJobResult | null = null;

        FakeServer.respond(containerUrl, containerTurtle([brokenDocumentUrl, workingDocumentUrl]));
        FakeServer.respond(brokenDocumentUrl, FakeResponse.internalServerError());
        FakeServer.respond(workingDocumentUrl, syncFixture('movie.ttl', { documentUrl: workingDocumentUrl }));

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ containerUrl, models: [Movie] }],
            onDocumentFailed: (event) => failedDocuments.push(event),
            onFinished: (res) => (result = res),
        });

        // Assert
        expect(await localEngine.readDocumentIfExists(workingDocumentUrl)).not.toBeNull();
        expect(result).toMatchObject({
            failedDocuments: new Map([[brokenDocumentUrl, [failedDocuments[0]?.error]]]),
            failedFiles: new Map(),
        });
        expect(failedDocuments).toEqual([{ url: brokenDocumentUrl, error: expect.any(Error), isExternal: true }]);
    });

    it('reports every error of failing sources while syncing', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const firstBrokenDocumentUrl = `${containerUrl}broken-1`;
        const secondBrokenDocumentUrl = `${containerUrl}broken-2`;
        const events: string[] = [];

        FakeServer.respond(containerUrl, containerTurtle([firstBrokenDocumentUrl, secondBrokenDocumentUrl]));
        FakeServer.respond(firstBrokenDocumentUrl, FakeResponse.internalServerError());
        FakeServer.respond(secondBrokenDocumentUrl, FakeResponse.internalServerError());

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ containerUrl, models: [Movie] }],
            onDocumentFailed: ({ url }) => events.push(url),
            onFinished: () => events.push('finished'),
        });

        // Assert
        expect(events).toHaveLength(3);
        expect(events[2]).toEqual('finished');
        expect(arraySorted(events.slice(0, 2))).toEqual(arraySorted([firstBrokenDocumentUrl, secondBrokenDocumentUrl]));
    });

    it('does not count external errors towards maxErrors', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const ownContainerUrl = fakeContainerUrl({ baseUrl: storageUrl });
        const ownDocumentUrl = fakeDocumentUrl({ containerUrl: ownContainerUrl });
        const forbiddenContainerUrl = `${otherStorageUrl}forbidden/`;
        const brokenContainerUrl = 'https://broken-pod.com/movies/';
        const workingContainerUrl = 'https://working-pod.com/movies/';
        const workingDocumentUrl = `${workingContainerUrl}the-substance`;
        const failedUrls: string[] = [];

        typeIndex.relatedRegistrations.related = [
            new TypeRegistration({ instanceContainer: ownContainerUrl, forClass: [expandIRI('schema:Movie')] }),
        ];

        FakeServer.respond(ownContainerUrl, containerTurtle([ownDocumentUrl]));
        FakeServer.respond(ownDocumentUrl, syncFixture('movie.ttl', { documentUrl: ownDocumentUrl }));
        FakeServer.respond(forbiddenContainerUrl, new Response(null, { status: 403 }));
        FakeServer.respond(brokenContainerUrl, FakeResponse.internalServerError());
        FakeServer.respond(workingContainerUrl, containerTurtle([workingDocumentUrl]));
        FakeServer.respond(workingDocumentUrl, syncFixture('movie.ttl', { documentUrl: workingDocumentUrl }));

        // Act
        await SyncJob.run({
            ...config,
            maxErrors: 1,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [
                { containerUrl: forbiddenContainerUrl, models: [Movie] },
                { containerUrl: brokenContainerUrl, models: [Movie] },
                { containerUrl: workingContainerUrl, models: [Movie] },
            ],
            onDocumentFailed: ({ url }) => failedUrls.push(url),
        });

        // Assert
        expect(arraySorted(failedUrls)).toEqual(arraySorted([forbiddenContainerUrl, brokenContainerUrl]));
        expect(await localEngine.readDocumentIfExists(ownDocumentUrl)).not.toBeNull();
        expect(await localEngine.readDocumentIfExists(workingDocumentUrl)).not.toBeNull();
    });

    it('aborts when external errors reach maxExternalErrors', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const firstContainerUrl = 'https://broken-pod.com/movies/';
        const secondContainerUrl = 'https://other-broken-pod.com/movies/';

        FakeServer.respond(firstContainerUrl, FakeResponse.internalServerError());
        FakeServer.respond(secondContainerUrl, FakeResponse.internalServerError());

        const job = new SyncJob({
            ...config,
            maxExternalErrors: 2,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [
                { containerUrl: firstContainerUrl, models: [Movie] },
                { containerUrl: secondContainerUrl, models: [Movie] },
            ],
        });

        job.completed.catch(() => null);

        // Act & Assert
        await expect(job.process()).rejects.toThrow('Too many external errors during sync (2).');
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith(`Failed syncing external document ${firstContainerUrl}`, expect.any(Error));
        expect(warn).toHaveBeenCalledWith(`Failed syncing external document ${secondContainerUrl}`, expect.any(Error));
    });

    it('counts own and external errors separately', async () => {
        // Arrange
        const ownContainerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        const externalContainerUrl = `${otherStorageUrl}movies/`;
        const failures: Record<string, boolean> = {};

        FakeServer.respond(ownContainerUrl, FakeResponse.internalServerError());
        FakeServer.respond(externalContainerUrl, FakeResponse.internalServerError());

        // Act
        await SyncJob.run({
            ...config,
            maxErrors: 2,
            maxExternalErrors: 2,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [
                { containerUrl: ownContainerUrl, models: [Movie] },
                { containerUrl: externalContainerUrl, models: [Movie] },
            ],
            onDocumentFailed: ({ url, isExternal }) => (failures[url] = isExternal),
        });

        // Assert
        expect(failures).toEqual({ [ownContainerUrl]: false, [externalContainerUrl]: true });
    });

    it('counts errors of sources in the user storage towards maxErrors', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });

        FakeServer.respond(containerUrl, FakeResponse.internalServerError());

        const job = new SyncJob({
            ...config,
            maxErrors: 1,
            applicationModels: [{ model: Movie, registration: true }],
            sources: [{ containerUrl, models: [Movie] }],
        });

        job.completed.catch(() => null);

        // Act & Assert
        await expect(job.process()).rejects.toThrow('Too many errors during sync (1).');
        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith(`Failed syncing document ${containerUrl}`, expect.any(Error));
    });

    it('treats registered containers in other storages as external', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const failedDocuments: DocumentFailedEvent[] = [];

        typeIndex.relatedRegistrations.related = [
            new TypeRegistration({ instanceContainer: containerUrl, forClass: [expandIRI('schema:Movie')] }),
        ];

        FakeServer.respond(containerUrl, FakeResponse.internalServerError());

        // Act
        await SyncJob.run({
            ...config,
            maxErrors: 1,
            applicationModels: [{ model: Movie, registration: true }],
            onDocumentFailed: (event) => failedDocuments.push(event),
        });

        // Assert
        expect(failedDocuments).toEqual([{ url: containerUrl, error: expect.any(Error), isExternal: true }]);
    });
});
