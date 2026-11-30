import { expandIRI } from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer, fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import type InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import type TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import TypeRegistration from 'soukai-bis/models/interop/TypeRegistration';
import UserWithHistory from 'soukai-bis/testing/stubs/UserWithHistory';
import { containerTurtle } from 'soukai-bis/testing/utils/rdf';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import SyncJob from './SyncJob';
import type { SyncJobConfig } from './SyncJob';
import { createLocalDocument, setupSyncTest } from './testing/helpers';
import type { SyncTestContext } from './testing/helpers';

describe('SyncJob backfill', () => {
    let localEngine: InMemoryEngine;
    let typeIndex: TypeIndex;
    let config: SyncTestContext['config'];
    let containerUrl: string;
    let documentUrl: string;
    let resourceUrl: string;

    beforeEach(() => {
        ({ localEngine, typeIndex, config } = setupSyncTest());

        containerUrl = fakeContainerUrl({ baseUrl: config.userProfile.storageUrls[0] });
        documentUrl = fakeDocumentUrl({ containerUrl });
        resourceUrl = `${documentUrl}#it`;

        typeIndex.relatedRegistrations.related = [
            new TypeRegistration({
                instanceContainer: containerUrl,
                forClass: [expandIRI('foaf:Person')],
            }),
        ];
    });

    it('backfills untracked remote changes', async () => {
        // Arrange
        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(personTurtle('Alicia'), '2021-06-01'));
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createLocalDocument(localEngine, documentUrl, personTurtle('Alice'));

        // Act
        await syncUsers();

        // Assert
        const user = await UserWithHistory.findOrFail(resourceUrl);
        const patch = FakeServer.getRequest('PATCH', documentUrl)?.body;

        expect(user.name).toEqual('Alicia');
        expect(user.updatedAt).toEqual(new Date('2021-06-01T00:00:00.000Z'));
        expect(await getNameOperationDates()).toEqual(['2021-01-01T00:00:00.000Z', '2021-06-01T00:00:00.000Z']);
        expect(patch).toContain('crdt/SetPropertyOperation');
        expect(patch).toContain('"Alicia"');
        expect(patch).toContain('"2021-06-01T00:00:00.000Z"');
    });

    it('keeps newer local changes over untracked remote changes', async () => {
        // Arrange
        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(personTurtle('Alicia'), '2021-06-01'));
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createLocalDocument(
            localEngine,
            documentUrl,
            personTurtle('Alice Local', operationTurtle('local', 'Alice Local', '2021-07-01')),
            { [resourceUrl]: { updatedAt: new Date('2021-07-01T00:00:00.000Z') } },
        );

        // Act
        await syncUsers();

        // Assert
        const user = await UserWithHistory.findOrFail(resourceUrl);
        const patch = FakeServer.getRequest('PATCH', documentUrl)?.body;

        expect(user.name).toEqual('Alice Local');
        expect(patch).toContain('"Alicia"');
        expect(patch).toContain('"Alice Local"');
        expect(await getNameOperationDates()).toEqual([
            '2021-01-01T00:00:00.000Z',
            '2021-06-01T00:00:00.000Z',
            '2021-07-01T00:00:00.000Z',
        ]);
    });

    it('keeps untracked remote changes over older local changes', async () => {
        // Arrange
        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(personTurtle('Alicia'), '2021-06-01'));
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        await createLocalDocument(
            localEngine,
            documentUrl,
            personTurtle('Alice Local', operationTurtle('local', 'Alice Local', '2021-03-01')),
            { [resourceUrl]: { updatedAt: new Date('2021-03-01T00:00:00.000Z') } },
        );

        // Act
        await syncUsers();

        // Assert
        const user = await UserWithHistory.findOrFail(resourceUrl);

        expect(user.name).toEqual('Alicia');
    });

    it('backfills untracked remote changes when pulling new documents', async () => {
        // Arrange
        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(personTurtle('Alicia'), '2021-06-01'));
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        // Act
        await syncUsers();

        // Assert
        const user = await UserWithHistory.findOrFail(resourceUrl);

        expect(user.name).toEqual('Alicia');
        expect(FakeServer.getRequest('PATCH', documentUrl)?.body).toContain('"Alicia"');
        expect(await getNameOperationDates()).toEqual(['2021-01-01T00:00:00.000Z', '2021-06-01T00:00:00.000Z']);
    });

    it('does not backfill tracked remote documents', async () => {
        // Arrange
        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(personTurtle('Alice'), '2021-06-01'));

        // Act
        await syncUsers();

        // Assert
        expect(FakeServer.getRequest('PATCH', documentUrl)).toBeNull();
        expect((await UserWithHistory.findOrFail(resourceUrl)).name).toEqual('Alice');
    });

    it('does not backfill unmanaged properties', async () => {
        // Arrange
        const turtleWithUnmanagedProperty = `
            ${personTurtle('Alice')}
            <${resourceUrl}> <http://purl.org/dc/terms/created> "2020-09-23T18:59:30Z"^^xsd:dateTime .
        `;

        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondOnce(documentUrl, remoteDocument(turtleWithUnmanagedProperty, '2021-06-01'));

        // Act
        await syncUsers();

        // Assert
        expect(FakeServer.getRequest('PATCH', documentUrl)).toBeNull();
        expect((await UserWithHistory.findOrFail(resourceUrl)).name).toEqual('Alice');
    });

    it('does not backfill resources deleted locally', async () => {
        // Arrange
        const resolveConflict = vi.fn(async () => 'delete' as const);

        FakeServer.respondOnce(containerUrl, containerTurtle([documentUrl]));
        FakeServer.respondWith(documentUrl, (request) =>
            request.method === 'GET'
                ? remoteDocument(personTurtle('Alicia'), '2021-06-01')
                : Promise.resolve(FakeResponse.success()),
        );

        await createLocalDocument(localEngine, documentUrl, '', {
            [resourceUrl]: {
                deletedAt: new Date('2021-05-01T00:00:00.000Z'),
                deletedOperations: [`${resourceUrl}-operation-inception`],
            },
        });

        // Act
        await syncUsers({ resolveConflict });

        // Assert
        const patch = FakeServer.getRequest('PATCH', documentUrl)?.body;
        const insertedTriples = patch?.split('INSERT DATA')[1];
        const localDocument = await localEngine.readDocumentIfExists(documentUrl);

        expect(resolveConflict).toHaveBeenCalledWith(expect.objectContaining({ type: 'resource-deleted-locally' }));
        expect(insertedTriples).toContain('crdt/Tombstone');
        expect(insertedTriples).not.toContain('crdt/SetPropertyOperation');
        expect(localDocument?.contains(resourceUrl) ?? false).toBe(false);
        expect(localDocument?.statements(undefined, undefined, resourceUrl) ?? []).toHaveLength(0);
    });

    it('does not backfill external sources', async () => {
        // Arrange
        const externalContainerUrl = fakeContainerUrl({ baseUrl: 'https://external.example/' });
        const externalDocumentUrl = `${externalContainerUrl}alice`;

        documentUrl = externalDocumentUrl;
        resourceUrl = `${externalDocumentUrl}#it`;

        FakeServer.respondOnce(externalContainerUrl, containerTurtle([externalDocumentUrl]));
        FakeServer.respondOnce(externalDocumentUrl, remoteDocument(personTurtle('Alicia'), '2021-06-01'));

        // Act
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: UserWithHistory, registration: false }],
            externalSources: [{ containerUrl: externalContainerUrl, models: [UserWithHistory] }],
        });

        // Assert
        expect(FakeServer.getRequest('PATCH', externalDocumentUrl)).toBeNull();
        expect((await UserWithHistory.findOrFail(resourceUrl)).name).toEqual('Alicia');
    });

    async function syncUsers(options: Partial<SyncJobConfig> = {}): Promise<void> {
        await SyncJob.run({
            ...config,
            applicationModels: [{ model: UserWithHistory, registration: true }],
            ...options,
        });
    }

    async function getNameOperationDates(): Promise<string[]> {
        const user = await UserWithHistory.findOrFail(resourceUrl);

        await user.loadRelation('operations');

        return (user.operations ?? [])
            .filter((operation) => 'property' in operation && operation.property === expandIRI('foaf:name'))
            .map((operation) => operation.date.toISOString())
            .sort();
    }

    function remoteDocument(contents: string, lastModifiedAt: string): Response {
        return FakeResponse.success(contents, { 'Last-Modified': new Date(lastModifiedAt).toUTCString() });
    }

    function personTurtle(name: string, operations: string = ''): string {
        return `
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <${resourceUrl}> a foaf:Person ; foaf:name "${name}" .

            <${resourceUrl}-metadata>
                a crdt:Metadata ;
                crdt:resource <${resourceUrl}> ;
                crdt:createdAt "2021-01-01T00:00:00.000Z"^^xsd:dateTime ;
                crdt:updatedAt "2021-01-01T00:00:00.000Z"^^xsd:dateTime .

            ${operationTurtle('inception', 'Alice', '2021-01-01')}
            ${operations}
        `;
    }

    function operationTurtle(name: string, value: string, day: string): string {
        return `
            <${resourceUrl}-operation-${name}>
                a crdt:SetPropertyOperation ;
                crdt:resource <${resourceUrl}> ;
                crdt:property foaf:name ;
                crdt:value "${value}" ;
                crdt:date "${day}T00:00:00.000Z"^^xsd:dateTime .
        `;
    }
});
