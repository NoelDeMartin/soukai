import { faker } from '@noeldemartin/faker';
import { expandIRI, quadsToJsonLD } from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer, fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import DocumentAlreadyExistsError from 'soukai-bis/errors/DocumentAlreadyExistsError';
import FileAlreadyExistsError from 'soukai-bis/errors/FileAlreadyExistsError';
import FileNotFoundError from 'soukai-bis/errors/FileNotFoundError';
import { LDP_CONTAINER, LDP_CONTAINS, LDP_CONTAINS_PREDICATE } from 'soukai-bis/lib/internals/rdf';
import SetPropertyOperation from 'soukai-bis/models/crdts/SetPropertyOperation';
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import SolidEngine from './SolidEngine';

describe('SolidEngine', () => {
    let engine: SolidEngine;

    beforeEach(() => {
        engine = new SolidEngine({ fetch: FakeServer.fetch });
    });

    it('creates documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const name = faker.name.firstName();

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound());
        FakeServer.respondOnce(documentUrl, FakeResponse.created());

        // Act
        await engine.createDocument(documentUrl, {
            '@id': documentUrl,
            '@type': expandIRI('foaf:Person'),
            [expandIRI('foaf:name')]: name,
        });

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            1,
            documentUrl,
            expect.objectContaining({
                headers: {
                    Accept: 'text/turtle',
                },
            }),
        );
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(2, documentUrl, expect.objectContaining({ method: 'PATCH' }));

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <>
                    a foaf:Person ;
                    foaf:name "${name}" .
            }
        `);
    });

    it('creates containers', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();

        FakeServer.respondOnce(containerUrl, FakeResponse.notFound());
        FakeServer.respondOnce(containerUrl, FakeResponse.created());

        // Act
        await engine.createDocument(containerUrl, {
            '@id': containerUrl,
            '@type': LDP_CONTAINER,
            [LDP_CONTAINS]: { '@id': fakeDocumentUrl() },
        });

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            1,
            containerUrl,
            expect.objectContaining({
                headers: {
                    Accept: 'text/turtle',
                },
            }),
        );
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            containerUrl,
            expect.objectContaining({
                method: 'PUT',
                headers: expect.objectContaining({
                    Link: '<http://www.w3.org/ns/ldp#BasicContainer>; rel="type"',
                    'If-None-Match': '*',
                }),
            }),
        );
    });

    it('creates containers with meta', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();

        FakeServer.respondOnce(containerUrl, FakeResponse.notFound());
        FakeServer.respondOnce(containerUrl, FakeResponse.created());
        FakeServer.respondOnce(`${containerUrl}.meta`, FakeResponse.success());

        // Act
        await engine.createDocument(containerUrl, {
            '@id': containerUrl,
            '@type': LDP_CONTAINER,
            [expandIRI('rdfs:label')]: 'My Container',
            [LDP_CONTAINS]: { '@id': fakeDocumentUrl() },
        });

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(3);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            containerUrl,
            expect.objectContaining({
                method: 'PUT',
            }),
        );
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            3,
            `${containerUrl}.meta`,
            expect.objectContaining({
                method: 'PATCH',
                body: expect.stringContaining('My Container'),
            }),
        );

        expect(FakeServer.fetchSpy.mock.calls[2]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                <> <http://www.w3.org/2000/01/rdf-schema#label> "My Container" .
            }
        `);
    });

    it('fails creating documents when they already exist', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const name = faker.name.firstName();

        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        // Act
        const createDocument = () =>
            engine.createDocument(documentUrl, {
                '@id': documentUrl,
                '@type': expandIRI('foaf:Person'),
                [expandIRI('foaf:name')]: name,
            });

        // Assert
        await expect(createDocument).rejects.toBeInstanceOf(DocumentAlreadyExistsError);

        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            1,
            documentUrl,
            expect.objectContaining({
                headers: {
                    Accept: 'text/turtle',
                },
            }),
        );
    });

    it('updates documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const resourceUrl = `${documentUrl}#it`;
        const oldName = faker.name.firstName();
        const name = faker.name.firstName();
        const property = expandIRI('foaf:name');

        FakeServer.respondOnce(
            documentUrl,
            `
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <${resourceUrl}>
                    a foaf:Person ;
                    foaf:name "${oldName}" .
            `,
        );
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        // Act
        await engine.updateDocument(documentUrl, [
            new SetPropertyOperation({
                resourceUrl,
                property,
                value: [name],
                date: new Date(),
            }),
        ]);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            documentUrl,
            expect.objectContaining({
                method: 'PATCH',
                headers: expect.objectContaining({
                    'Content-Type': 'application/sparql-update',
                }),
            }),
        );

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            DELETE DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${oldName}" .
            } ;
            INSERT DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${name}" .
            }
        `);
    });

    it('updating documents with multiple SetPropertyOperations uses only the latest', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const resourceUrl = `${documentUrl}#it`;
        const oldName = faker.name.firstName();
        const firstName = faker.name.firstName();
        const secondName = faker.name.firstName();
        const property = expandIRI('foaf:name');

        FakeServer.respondOnce(
            documentUrl,
            `
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <${resourceUrl}>
                    a foaf:Person ;
                    foaf:name "${oldName}" .
            `,
        );
        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        // Act
        await engine.updateDocument(documentUrl, [
            new SetPropertyOperation({
                resourceUrl,
                property,
                value: [secondName],
                date: new Date('2026-06-01T00:00:00Z'),
            }),
            new SetPropertyOperation({
                resourceUrl,
                property,
                value: [firstName],
                date: new Date('2026-05-01T00:00:00Z'),
            }),
        ]);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            documentUrl,
            expect.objectContaining({
                method: 'PATCH',
                headers: expect.objectContaining({
                    'Content-Type': 'application/sparql-update',
                }),
            }),
        );

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            DELETE DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${oldName}" .
            } ;
            INSERT DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${secondName}" .
            }
        `);
    });

    it('updates containers', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();

        // Act
        await engine.updateDocument(containerUrl, [
            new SetPropertyOperation({
                resourceUrl: containerUrl,
                property: LDP_CONTAINS_PREDICATE.value,
                value: [fakeDocumentUrl()],
                date: new Date(),
            }).setNamedNode(true),
        ]);

        // Assert
        expect(FakeServer.fetch).not.toHaveBeenCalled();
    });

    it('updates containers meta', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const oldName = faker.name.firstName();
        const name = faker.name.firstName();
        const property = expandIRI('rdfs:label');

        FakeServer.respondOnce(
            containerUrl,
            FakeResponse.success(
                `
                    @prefix ldp: <http://www.w3.org/ns/ldp#> .
                    @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

                    <${containerUrl}>
                        a ldp:Container, ldp:BasicContainer ;
                        rdfs:label "${oldName}" .
                `,
                { Link: `<${containerUrl}.custom-meta>; rel="describedBy"` },
            ),
        );
        FakeServer.respondOnce(`${containerUrl}.custom-meta`, FakeResponse.success());

        // Act
        await engine.updateDocument(containerUrl, [
            new SetPropertyOperation({
                resourceUrl: containerUrl,
                property: LDP_CONTAINS_PREDICATE.value,
                value: [fakeDocumentUrl()],
                date: new Date(),
            }).setNamedNode(true),
            new SetPropertyOperation({
                resourceUrl: containerUrl,
                property,
                value: [name],
                date: new Date(),
            }),
        ]);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            `${containerUrl}.custom-meta`,
            expect.objectContaining({
                method: 'PATCH',
                headers: expect.objectContaining({
                    'Content-Type': 'application/sparql-update',
                }),
            }),
        );

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            DELETE DATA {
                <> <http://www.w3.org/2000/01/rdf-schema#label> "${oldName}" .
            } ;
            INSERT DATA {
                <> <http://www.w3.org/2000/01/rdf-schema#label> "${name}" .
            }
        `);
    });

    it('reads documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const name = faker.name.firstName();

        FakeServer.respond(
            documentUrl,
            `
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <${documentUrl}>
                    a foaf:Person ;
                    foaf:name "${name}" .
            `,
        );

        // Act
        const document = await engine.readDocument(documentUrl);

        // Assert
        await expect(await quadsToJsonLD(document.getQuads())).toEqualJsonLD({
            '@id': documentUrl,
            '@type': expandIRI('foaf:Person'),
            [expandIRI('foaf:name')]: name,
        });
    });

    it('deletes documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();

        FakeServer.respondOnce(documentUrl, FakeResponse.success());

        // Act
        await engine.deleteDocument(documentUrl);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(1, documentUrl, expect.objectContaining({ method: 'DELETE' }));
    });

    it('writes files', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;

        FakeServer.respondOnce(fileUrl, FakeResponse.created());

        // Act
        await engine.writeFile(fileUrl, new Blob(['page'], { type: 'image/png' }));

        // Assert
        expect(FakeServer.getRequest('PUT', fileUrl)?.headers).toEqual({ 'Content-Type': 'image/png' });
    });

    it('creates files', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;

        FakeServer.respondOnce(fileUrl, FakeResponse.created());

        // Act
        await engine.createFile(fileUrl, new Blob(['page'], { type: 'image/png' }));

        // Assert
        expect(FakeServer.getRequest('PUT', fileUrl)?.headers).toEqual({
            'Content-Type': 'image/png',
            'If-None-Match': '*',
        });
    });

    it('fails creating existing files', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;

        FakeServer.respondOnce(fileUrl, new FakeResponse('', {}, 412));

        // Act & Assert
        await expect(engine.createFile(fileUrl, new Blob(['page']))).rejects.toThrow(FileAlreadyExistsError);
    });

    it('reads files', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;
        const missingFileUrl = `${fakeContainerUrl()}002.png`;

        FakeServer.respondOnce(fileUrl, new Response('page'));
        FakeServer.respondOnce(missingFileUrl, FakeResponse.notFound());

        // Act
        const blob = await engine.readFile(fileUrl);

        // Assert
        expect(await blob.text()).toEqual('page');
        await expect(engine.readFile(missingFileUrl)).rejects.toThrow(FileNotFoundError);
    });

    it('reads files metadata', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;
        const lastModifiedAt = new Date('2026-11-17T07:00:00Z');

        FakeServer.respondOnce(
            fileUrl,
            new Response(null, {
                headers: { 'Content-Type': 'image/png; charset=binary', 'Last-Modified': lastModifiedAt.toUTCString() },
            }),
        );

        // Act
        const metadata = await engine.readFileMetadata(fileUrl);

        // Assert
        expect(FakeServer.getRequest('HEAD', fileUrl)).not.toBeNull();
        expect(metadata).toEqual({ mimeType: 'image/png', lastModifiedAt });
    });

    it('deletes files', async () => {
        // Arrange
        const fileUrl = `${fakeContainerUrl()}001.png`;
        const missingFileUrl = `${fakeContainerUrl()}002.png`;

        FakeServer.respondOnce(fileUrl, FakeResponse.success());
        FakeServer.respondOnce(missingFileUrl, FakeResponse.notFound());

        // Act
        await engine.deleteFile(fileUrl);
        await engine.deleteFile(missingFileUrl);

        // Assert
        expect(FakeServer.getRequest('DELETE', fileUrl)).not.toBeNull();
        expect(FakeServer.getRequest('DELETE', missingFileUrl)).not.toBeNull();
    });
});
