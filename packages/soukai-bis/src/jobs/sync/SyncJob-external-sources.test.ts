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
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import SyncJob from './SyncJob';
import type { ExternalDocumentFailedEvent, SyncJobResult } from './SyncJob';
import { createUnsyncedDocument, setupSyncTest, syncFixture } from './testing/helpers';
import type { SyncTestContext } from './testing/helpers';

describe('SyncJob external sources', () => {
    let localEngine: InMemoryEngine;
    let typeIndex: TypeIndex;
    let config: SyncTestContext['config'];

    const otherStorageUrl = 'https://other-pod.com/';

    beforeEach(() => {
        ({ localEngine, typeIndex, config } = setupSyncTest());
    });

    it('pulls external containers and instances without registering them', async () => {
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
            externalSources: [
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

    it('pushes local documents in external sources without registering them', async () => {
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
            externalSources: [{ containerUrl, models: [Movie] }],
            onModelsRegistered: ({ models }) => registeredModels.push(models),
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(FakeServer.getRequests().filter(({ method }) => method === 'PATCH')).toHaveLength(1);
        expect(registeredModels).toEqual([]);
        expect((await localEngine.getDocumentsLastModifiedAt())[documentUrl]).toBeInstanceOf(Date);
    });

    it('pushes external instances missing remotely', async () => {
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
            externalSources: [{ instanceUrl, models: [User] }],
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it('pushes external instances once', async () => {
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
            externalSources: [{ instanceUrl, models: [User] }],
        });

        // Assert
        expect(FakeServer.getRequests('PATCH', documentUrl)).toHaveLength(1);
        expect(FakeServer.getRequest('PATCH', documentUrl)?.body).toEqualSparql(syncFixture('add-second-name.sparql'));
        expect(await localEngine.getDocumentLocalChanges(documentUrl)).toBeNull();
    });

    it('keeps syncing external sources with failing documents', async () => {
        // Arrange
        const containerUrl = `${otherStorageUrl}movies/`;
        const brokenDocumentUrl = `${containerUrl}broken`;
        const workingDocumentUrl = `${containerUrl}the-substance`;
        const failedDocuments: ExternalDocumentFailedEvent[] = [];
        let result: SyncJobResult | null = null;

        FakeServer.respond(containerUrl, containerTurtle([brokenDocumentUrl, workingDocumentUrl]));
        FakeServer.respond(brokenDocumentUrl, FakeResponse.internalServerError());
        FakeServer.respond(workingDocumentUrl, syncFixture('movie.ttl', { documentUrl: workingDocumentUrl }));

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: Movie, registration: true }],
            externalSources: [{ containerUrl, models: [Movie] }],
            onExternalDocumentFailed: (event) => failedDocuments.push(event),
            onFinished: (res) => (result = res),
        });

        // Assert
        expect(await localEngine.readDocumentIfExists(workingDocumentUrl)).not.toBeNull();
        expect(result).toMatchObject({
            failedDocuments: new Map(),
            failedFiles: new Map(),
            failedExternalDocuments: new Map([[brokenDocumentUrl, [failedDocuments[0]?.error]]]),
            failedExternalFiles: new Map(),
        });
        expect(failedDocuments).toEqual([
            { source: { containerUrl, models: [Movie] }, url: brokenDocumentUrl, error: expect.any(Error) },
        ]);
    });

    it('reports every error of failing external sources while syncing', async () => {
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
            externalSources: [{ containerUrl, models: [Movie] }],
            onExternalDocumentFailed: ({ url }) => events.push(url),
            onFinished: () => events.push('finished'),
        });

        // Assert
        expect(events).toHaveLength(3);
        expect(events[2]).toEqual('finished');
        expect(arraySorted(events.slice(0, 2))).toEqual(arraySorted([firstBrokenDocumentUrl, secondBrokenDocumentUrl]));
    });

    it('reports errors per source without failing the sync', async () => {
        // Arrange
        const storageUrl = config.userProfile.storageUrls[0];
        const ownContainerUrl = fakeContainerUrl({ baseUrl: storageUrl });
        const ownDocumentUrl = fakeDocumentUrl({ containerUrl: ownContainerUrl });
        const forbiddenContainerUrl = `${otherStorageUrl}forbidden/`;
        const brokenContainerUrl = 'https://broken-pod.com/movies/';
        const workingContainerUrl = 'https://working-pod.com/movies/';
        const workingDocumentUrl = `${workingContainerUrl}the-substance`;
        const failedSourceUrls: string[] = [];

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
        const result = { failedExternalDocuments: new Map<string, unknown[]>() };

        await SyncJob.run({
            ...config,
            maxErrors: 1,
            applicationModels: [{ model: Movie, registration: true }],
            externalSources: [
                { containerUrl: forbiddenContainerUrl, models: [Movie] },
                { containerUrl: brokenContainerUrl, models: [Movie] },
                { containerUrl: workingContainerUrl, models: [Movie] },
            ],
            onExternalDocumentFailed: ({ source }) => failedSourceUrls.push(source.containerUrl ?? ''),
            onFinished: (res) => (result.failedExternalDocuments = res.failedExternalDocuments),
        });

        // Assert
        expect(arraySorted(failedSourceUrls)).toEqual(arraySorted([forbiddenContainerUrl, brokenContainerUrl]));
        expect(arraySorted(Array.from(result.failedExternalDocuments.keys()))).toEqual(
            arraySorted([forbiddenContainerUrl, brokenContainerUrl]),
        );
        expect(await localEngine.readDocumentIfExists(ownDocumentUrl)).not.toBeNull();
        expect(await localEngine.readDocumentIfExists(workingDocumentUrl)).not.toBeNull();
    });
});
