import { expandIRI } from '@noeldemartin/solid-utils';
import { fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import { openDB } from 'idb';
import SoukaiIndexedDB from 'soukai-bis/lib/internals/SoukaiIndexedDB';
import { getNamespace } from 'soukai-bis/lib/namespace';
import SetPropertyOperation from 'soukai-bis/models/crdts/SetPropertyOperation';
import { describe, expect, it } from 'vite-plus/test';

import IndexedDBEngine from './IndexedDBEngine';

describe('IndexedDBEngine snapshots', () => {
    it('upgrades databases from the previous version', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });
        const legacyDatabase = await openDB(getNamespace(), 1, {
            upgrade(database) {
                const documents = database.createObjectStore('documents', { keyPath: 'url' });

                database.createObjectStore('containers', { keyPath: 'url' });
                database.createObjectStore('files', { keyPath: 'url' }).createIndex('containerUrl', 'containerUrl');
                database.createObjectStore('fileContents', { keyPath: 'url' });
                database.createObjectStore('computedAttributes', { keyPath: ['model', 'url'] });
                database
                    .createObjectStore('localChanges', { keyPath: 'documentUrl' })
                    .createIndex('containerUrl', 'containerUrl');
                documents.createIndex('containerUrl', 'containerUrl');
                documents.createIndex('lastModifiedAt', 'lastModifiedAt');
                documents.createIndex('status', 'status');
            },
        });

        await legacyDatabase.put('containers', { url: containerUrl });
        await legacyDatabase.put('documents', {
            url: documentUrl,
            containerUrl,
            resources: {
                [`${documentUrl}#it`]: [
                    { p: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', o: expandIRI('foaf:Person') },
                    { p: expandIRI('foaf:name'), o: { v: 'Alicia', lang: 'es' } },
                ],
            },
        });

        legacyDatabase.close();

        // Act
        const engine = new IndexedDBEngine();
        const document = await engine.readDocument(documentUrl);

        await engine.writeSnapshots('people', [{ document, data: 'alicia' }]);

        // Assert
        const name = document.statement(`${documentUrl}#it`, 'foaf:name')?.object;

        expect(document.statement(`${documentUrl}#it`, 'rdf:type')?.object.value).toEqual(expandIRI('foaf:Person'));
        expect(name?.value).toEqual('Alicia');
        expect(name?.termType === 'Literal' && name.language).toEqual('es');
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: { [documentUrl]: 'alicia' },
            missingDocumentUrls: [],
        });
    });

    it('reads snapshots until documents are modified', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const aliceUrl = fakeDocumentUrl({ containerUrl });
        const bobUrl = fakeDocumentUrl({ containerUrl });

        await engine.createDocument(aliceUrl, { '@id': `${aliceUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });
        await engine.createDocument(bobUrl, { '@id': `${bobUrl}#it`, [expandIRI('foaf:name')]: 'Bob' });

        const aliceDocument = await engine.readDocument(aliceUrl);
        const bobDocument = await engine.readDocument(bobUrl);

        await engine.writeSnapshots('people', [
            { document: aliceDocument, data: 'alice' },
            { document: bobDocument, data: 'bob' },
        ]);

        // Act
        const beforeUpdate = await engine.readSnapshots('people', containerUrl);

        await engine.updateDocument(aliceUrl, [renameOperation(aliceUrl, 'Alicia')]);

        const afterUpdate = await engine.readSnapshots('people', containerUrl);

        // Assert
        expect(beforeUpdate).toEqual({ snapshots: { [aliceUrl]: 'alice', [bobUrl]: 'bob' }, missingDocumentUrls: [] });
        expect(afterUpdate).toEqual({ snapshots: { [bobUrl]: 'bob' }, missingDocumentUrls: [aliceUrl] });
        expect(await engine.readSnapshots('other', containerUrl)).toEqual({
            snapshots: {},
            missingDocumentUrls: expect.arrayContaining([aliceUrl, bobUrl]),
        });
    });

    it('clears snapshots', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });
        await engine.writeSnapshots('people', [{ document: await engine.readDocument(documentUrl), data: 'alice' }]);

        // Act
        await engine.clearSnapshots();

        // Assert
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: {},
            missingDocumentUrls: [documentUrl],
        });
        expect(await engine.readDocument(documentUrl)).toBeTruthy();
    });

    it('prunes orphaned model snapshots with stale schema hashes', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const childContainerUrl = fakeContainerUrl({ baseUrl: containerUrl });
        const documentUrl = fakeDocumentUrl({ containerUrl });
        const childDocumentUrl = fakeDocumentUrl({ containerUrl: childContainerUrl });

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });
        await engine.createDocument(childDocumentUrl, {
            '@id': `${childDocumentUrl}#it`,
            [expandIRI('foaf:name')]: 'Bob',
        });

        const document = await engine.readDocument(documentUrl);
        const childDocument = await engine.readDocument(childDocumentUrl);

        await engine.writeSnapshots('models:Movie:old1', [
            { document, data: 'old-movie-1' },
            { document: childDocument, data: 'old-child-movie-1' },
        ]);
        await engine.writeSnapshots('models:Movie:old2', [{ document, data: 'old-movie-2' }]);
        await engine.writeSnapshots('models:Movie:current', [{ document, data: 'current-movie' }]);
        await engine.writeSnapshots('models:Show:v1', [{ document, data: 'show' }]);
        await engine.writeSnapshots('models:MovieList:v1', [{ document, data: 'movie-list' }]);

        // Act
        const result = await engine.readSnapshots('models:Movie:current', containerUrl, { depth: 1 });

        // Assert
        const connection = await SoukaiIndexedDB.connect();
        const storedKeys = (await connection.getAllKeys('snapshots')).map(([, , key]) => key);

        expect(result).toEqual({
            snapshots: { [documentUrl]: 'current-movie' },
            missingDocumentUrls: [childDocumentUrl],
        });
        expect(storedKeys).toEqual(['models:Movie:current', 'models:MovieList:v1', 'models:Show:v1']);
    });

    it('ignores snapshots of documents modified after reading them', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });

        const staleDocument = await engine.readDocument(documentUrl);

        await engine.updateDocument(documentUrl, [renameOperation(documentUrl, 'Alicia')]);

        // Act
        await engine.writeSnapshots('people', [{ document: staleDocument, data: 'alice' }]);

        // Assert
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: {},
            missingDocumentUrls: [documentUrl],
        });
    });

    it('writes snapshots for documents read by container', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });

        const documents = await engine.readDocuments({ containerUrl });
        const document = documents[documentUrl]!;

        // Act
        await engine.writeSnapshots('people', [{ document, data: 'alice' }]);

        // Assert
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: { [documentUrl]: 'alice' },
            missingDocumentUrls: [],
        });
    });

    it('writes model snapshots without computed attributes', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });
        const snapshot = {
            documentUrl,
            nodes: [
                { modelName: 'Movie', attributes: { title: 'Spirited Away' }, computed: { credits: ['Miyazaki'] } },
                { modelName: 'Metadata', attributes: {} },
            ],
        };

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });

        const document = await engine.readDocument(documentUrl);

        // Act
        await engine.writeSnapshots('models:Movie:v1', [{ document, data: [snapshot] }]);
        await engine.writeSnapshots('people', [{ document, data: [snapshot] }]);

        // Assert
        expect(await engine.readSnapshots('models:Movie:v1', containerUrl)).toEqual({
            snapshots: {
                [documentUrl]: [
                    {
                        documentUrl,
                        nodes: [
                            { modelName: 'Movie', attributes: { title: 'Spirited Away' } },
                            { modelName: 'Metadata', attributes: {} },
                        ],
                    },
                ],
            },
            missingDocumentUrls: [],
        });
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: { [documentUrl]: [snapshot] },
            missingDocumentUrls: [],
        });
        expect(snapshot.nodes[0]?.computed).toEqual({ credits: ['Miyazaki'] });
    });

    it('ignores stale snapshots of documents created again after dropping containers', async () => {
        // Arrange
        const engine = new IndexedDBEngine();
        const containerUrl = fakeContainerUrl();
        const documentUrl = fakeDocumentUrl({ containerUrl });

        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Alice' });

        const staleDocument = await engine.readDocument(documentUrl);

        await engine.dropContainers([containerUrl]);
        await engine.createDocument(documentUrl, { '@id': `${documentUrl}#it`, [expandIRI('foaf:name')]: 'Bob' });

        // Act
        await engine.writeSnapshots('people', [{ document: staleDocument, data: 'alice' }]);

        // Assert
        expect(await engine.readSnapshots('people', containerUrl)).toEqual({
            snapshots: {},
            missingDocumentUrls: [documentUrl],
        });
    });

    function renameOperation(documentUrl: string, name: string): SetPropertyOperation {
        return new SetPropertyOperation({
            resourceUrl: `${documentUrl}#it`,
            property: expandIRI('foaf:name'),
            value: [name],
            date: new Date(),
        });
    }
});
