import { expandIRI } from '@noeldemartin/solid-utils';
import { fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import { openDB } from 'idb';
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

    function renameOperation(documentUrl: string, name: string): SetPropertyOperation {
        return new SetPropertyOperation({
            resourceUrl: `${documentUrl}#it`,
            property: expandIRI('foaf:name'),
            value: [name],
            date: new Date(),
        });
    }
});
