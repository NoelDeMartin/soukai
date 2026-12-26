import { faker } from '@noeldemartin/faker';
import { quadsToTurtle, turtleToQuads } from '@noeldemartin/solid-utils';
import { fakeContainerUrl, fakeDocumentUrl, fakeResourceUrl } from '@noeldemartin/testing';
import { urlRoute } from '@noeldemartin/utils';
import { fileLocalChanges } from 'soukai-bis/engines/local-changes';
import { requireSafeContainerUrl, safeContainerUrl } from 'soukai-bis/lib/internals/urls';
import { trackLocalChanges } from 'soukai-bis/models/local-changes';
import Movie from 'soukai-bis/testing/stubs/Movie';
import WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { engine } from 'soukai-bis/testing/utils/engines';
import { loadFixture } from 'soukai-bis/testing/utils/fixtures';
import { describe, expect, it, vi } from 'vite-plus/test';

import MigrateLocalUrlsJob from './MigrateLocalUrlsJob';

describe('MigrateLocalUrlsJob', () => {
    it('migrates files', async () => {
        // Arrange
        const movieDocumentUrl = fakeDocumentUrl({ containerUrl: Movie.defaultContainerUrl });
        const movieUrl = fakeResourceUrl({ documentUrl: movieDocumentUrl });
        const fileUrl = `${Movie.defaultContainerUrl}poster.png`;
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: `https://${faker.internet.domainName()}` });
        const migratedFileUrl = `${remoteContainerUrl}poster.png`;

        await Movie.create({ url: movieUrl, title: 'Spirited Away' });
        await engine.writeFile(fileUrl, new Blob(['poster'], { type: 'image/png' }), {
            localChanges: fileLocalChanges(fileUrl, 'created'),
        });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [Movie.defaultContainerUrl]: remoteContainerUrl },
        });

        // Assert
        const migratedDocumentUrl = movieDocumentUrl.replace(Movie.defaultContainerUrl, remoteContainerUrl);

        expect(await engine.getLocalFile(fileUrl)).toBeNull();
        expect(await engine.getDocumentLocalChanges(fileUrl)).toBeNull();
        expect(await engine.getLocalFile(migratedFileUrl)).toMatchObject({
            url: migratedFileUrl,
            containerUrl: remoteContainerUrl,
            mimeType: 'image/png',
        });
        expect(await (await engine.readFile(migratedFileUrl)).text()).toEqual('poster');
        expect(await engine.getDocumentLocalChanges(migratedFileUrl)).toEqual({
            resources: { [migratedFileUrl]: { createdAt: new Date() } },
        });
        expect(await engine.readDocumentIfExists(migratedDocumentUrl)).not.toBeNull();
        expect(JSON.stringify(engine.documents[remoteContainerUrl]?.graph)).not.toContain('poster.png');
    });

    it('migrates urls', async () => {
        // Arrange
        const movieDocumentUrl = fakeDocumentUrl({ containerUrl: Movie.defaultContainerUrl });
        const movieUrl = fakeResourceUrl({ documentUrl: movieDocumentUrl });
        const nestedMovieDocumentUrl = fakeDocumentUrl({
            containerUrl: fakeContainerUrl({ baseUrl: Movie.defaultContainerUrl }),
        });
        const nestedMovieUrl = fakeResourceUrl({ documentUrl: nestedMovieDocumentUrl });
        const remoteContainerUrl = fakeContainerUrl({
            baseUrl: `https://${faker.internet.domainName()}`,
        });

        await Movie.create({ url: movieUrl, title: 'The Phantom of Baker Street' });
        await Movie.create({ url: nestedMovieUrl, title: 'The Cat' });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: {
                [Movie.defaultContainerUrl]: remoteContainerUrl,
            },
        });

        // Assert
        const engineContainerUrls = Object.keys(engine.documents);
        const migratedDocumentUrl = movieDocumentUrl.replace(Movie.defaultContainerUrl, remoteContainerUrl);
        const migratedDocument = await engine.readDocument(migratedDocumentUrl);
        const migratedNestedDocumentUrl = nestedMovieDocumentUrl.replace(Movie.defaultContainerUrl, remoteContainerUrl);
        const migratedNestedDocument = await engine.readDocument(migratedNestedDocumentUrl);

        expect(quadsToTurtle(migratedDocument.getQuads())).toEqualTurtle(
            fixture('movie.ttl', {
                documentUrl: migratedDocumentUrl,
                title: 'The Phantom of Baker Street',
            }),
        );

        expect(quadsToTurtle(migratedNestedDocument.getQuads())).toEqualTurtle(
            fixture('movie.ttl', {
                documentUrl: migratedNestedDocumentUrl,
                title: 'The Cat',
            }),
        );

        expect(engineContainerUrls).toHaveLength(6);
        expect(engineContainerUrls).toEqual(
            expect.arrayContaining([
                'https://',
                migratedDocumentUrl,
                migratedNestedDocumentUrl,
                safeContainerUrl(migratedDocumentUrl),
                safeContainerUrl(migratedNestedDocumentUrl),
                safeContainerUrl(requireSafeContainerUrl(migratedDocumentUrl)),
            ]),
        );
    });

    it('migrates prefixes along with urls', async () => {
        // Arrange
        const localDocUrl = 'local://tasks/task-1';
        const remoteContainerUrl = 'https://alice.example.org/tasks/';
        const remoteDocUrl = 'https://alice.example.org/tasks/task-1';
        const quads = await turtleToQuads(`
            @prefix schema: <https://schema.org/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .

            <${localDocUrl}#it>
                a schema:Action ;
                schema:name "Buy milk" ;
                schema:actionStatus schema:CompletedActionStatus .

            <${localDocUrl}#op-1>
                a crdt:SetPropertyOperation ;
                crdt:resource <${localDocUrl}#it> ;
                crdt:property schema:name ;
                crdt:value "Buy milk" .

            <${localDocUrl}#op-type>
                a crdt:SetPropertyOperation ;
                crdt:resource <${localDocUrl}#it> ;
                crdt:property <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> ;
                crdt:value schema:Action .
        `);

        await engine.createDocument(localDocUrl, quads);

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { 'local://tasks/': remoteContainerUrl },
            prefixes: { 'https://schema.org/': 'http://schema.org/' },
        });

        // Assert
        const migrated = await engine.readDocument(remoteDocUrl);

        expect(quadsToTurtle(migrated.getQuads())).toEqualTurtle(`
            @prefix schema: <http://schema.org/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .

            <${remoteDocUrl}#it>
                a schema:Action ;
                schema:name "Buy milk" ;
                schema:actionStatus schema:CompletedActionStatus .

            <${remoteDocUrl}#op-1>
                a crdt:SetPropertyOperation ;
                crdt:resource <${remoteDocUrl}#it> ;
                crdt:property schema:name ;
                crdt:value "Buy milk" .

            <${remoteDocUrl}#op-type>
                a crdt:SetPropertyOperation ;
                crdt:resource <${remoteDocUrl}#it> ;
                crdt:property <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> ;
                crdt:value schema:Action .
        `);
    });

    it('rewrites prefixes in place for documents that do not move', async () => {
        // Arrange
        const taskDocUrl = 'local://tasks/task-1';
        const noteDocUrl = 'local://notes/note-1';
        const dataUrl = 'https://schema.org.example.org/resource';

        await engine.createDocument(
            taskDocUrl,
            await turtleToQuads(`
                @prefix schema: <https://schema.org/> .

                <${taskDocUrl}#it>
                    a schema:Action ;
                    schema:name "Task" ;
                    schema:sameAs <${dataUrl}> .
            `),
        );
        await engine.createDocument(
            noteDocUrl,
            await turtleToQuads(`
                @prefix schema: <https://schema.org/> .

                <${noteDocUrl}#it>
                    a schema:Note ;
                    schema:text "Note" .
            `),
        );

        // Act - only prefixes, no migrations
        await MigrateLocalUrlsJob.run({
            prefixes: { 'https://schema.org/': 'http://schema.org/' },
        });

        // Assert - both documents rewritten in place, data url untouched, containers not dropped
        const taskDoc = await engine.readDocument(taskDocUrl);
        const noteDoc = await engine.readDocument(noteDocUrl);

        expect(quadsToTurtle(taskDoc.getQuads())).toEqualTurtle(`
            @prefix schema: <http://schema.org/> .

            <${taskDocUrl}#it>
                a schema:Action ;
                schema:name "Task" ;
                schema:sameAs <${dataUrl}> .
        `);
        expect(quadsToTurtle(noteDoc.getQuads())).toEqualTurtle(`
            @prefix schema: <http://schema.org/> .

            <${noteDocUrl}#it>
                a schema:Note ;
                schema:text "Note" .
        `);
    });

    it('migrates local changes', async () => {
        // Arrange

        trackLocalChanges(WatchAction);

        const action = await WatchAction.create({ startTime: new Date() });
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: 'https://my-pod.com/' });

        vi.advanceTimersByTime(1000);
        await action.update({ startTime: new Date() });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [WatchAction.defaultContainerUrl]: remoteContainerUrl },
        });

        // Assert
        const migratedUrl = action.url.replace(WatchAction.defaultContainerUrl, remoteContainerUrl);
        const localChanges = await engine.getDocumentLocalChanges(urlRoute(migratedUrl));
        const resourceChanges = localChanges?.resources[migratedUrl];
        const operationUrls = resourceChanges?.newOperations ?? [];

        expect(Object.keys(await engine.getDocumentsLocalChanges())).toEqual([urlRoute(migratedUrl)]);
        expect(resourceChanges?.createdAt).toBeInstanceOf(Date);
        expect(operationUrls).toHaveLength(1);
        expect(operationUrls[0]?.startsWith(migratedUrl)).toBe(true);
    });

    it('creates local changes for files without them', async () => {
        // Arrange
        const fileUrl = `${Movie.defaultContainerUrl}poster.png`;
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: 'https://my-pod.com/' });
        const migratedFileUrl = `${remoteContainerUrl}poster.png`;

        await engine.writeFile(fileUrl, new Blob(['poster'], { type: 'image/png' }));

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [Movie.defaultContainerUrl]: remoteContainerUrl },
        });

        // Assert
        expect(await engine.getDocumentLocalChanges(migratedFileUrl)).toEqual({
            resources: { [migratedFileUrl]: { createdAt: expect.any(Date) } },
        });
    });

    it('creates local changes for documents without them', async () => {
        // Arrange
        const action = await WatchAction.create({ startTime: new Date() });
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: 'https://my-pod.com/' });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [WatchAction.defaultContainerUrl]: remoteContainerUrl },
        });

        // Assert
        const migratedUrl = action.url.replace(WatchAction.defaultContainerUrl, remoteContainerUrl);

        expect(await engine.getDocumentsLocalChanges()).toEqual({
            [urlRoute(migratedUrl)]: { resources: { [migratedUrl]: { createdAt: expect.any(Date) } } },
        });
    });

    it('resumes migrations interrupted before deleting local documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl({ containerUrl: Movie.defaultContainerUrl });
        const movieUrl = fakeResourceUrl({ documentUrl });
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: 'https://my-pod.com/' });
        const migratedUrl = movieUrl.replace(Movie.defaultContainerUrl, remoteContainerUrl);
        const migratedDocumentUrl = urlRoute(migratedUrl);

        await Movie.create({ url: migratedUrl, title: 'Outdated title' });
        await Movie.create({ url: movieUrl, title: 'Spirited Away' });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [Movie.defaultContainerUrl]: remoteContainerUrl },
        });

        // Assert
        const migratedDocument = await engine.readDocument(migratedDocumentUrl);

        expect(await engine.readDocumentIfExists(documentUrl)).toBeNull();
        expect(quadsToTurtle(migratedDocument.getQuads())).toEqualTurtle(
            fixture('movie.ttl', { documentUrl: migratedDocumentUrl, title: 'Spirited Away' }),
        );
        expect(await engine.getDocumentsLocalChanges()).toEqual({
            [migratedDocumentUrl]: { resources: { [migratedUrl]: { createdAt: expect.any(Date) } } },
        });
    });

    it('ignores child triples when migrating containers', async () => {
        // Arrange
        const localContainerUrl = Movie.defaultContainerUrl;
        const movieDocumentUrl = `${localContainerUrl}movie-1`;
        const remoteContainerUrl = fakeContainerUrl({ baseUrl: 'https://my-pod.com/' });

        await engine.createDocument(
            localContainerUrl,
            await turtleToQuads(
                `
                    @prefix ldp: <http://www.w3.org/ns/ldp#> .
                    @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

                    <>
                        a ldp:Container, ldp:BasicContainer ;
                        rdfs:label "My Movies" .
                    <${movieDocumentUrl}> rdfs:label "Child metadata" .
                `,
                { baseIRI: localContainerUrl },
            ),
        );
        await Movie.create({ url: `${movieDocumentUrl}#it`, title: 'Spirited Away' });

        // Act
        await MigrateLocalUrlsJob.run({
            migrations: { [localContainerUrl]: remoteContainerUrl },
        });

        // Assert
        expect(JSON.stringify(engine.documents[remoteContainerUrl]?.graph)).toContain('My Movies');
        expect(JSON.stringify(engine.documents[remoteContainerUrl]?.graph)).not.toContain('Child metadata');
    });

    function fixture<T = string>(name: string, replacements: Record<string, string> = {}): T {
        return loadFixture<T>(new URL(`./testing/fixtures/${name}`, import.meta.url), replacements);
    }
});
