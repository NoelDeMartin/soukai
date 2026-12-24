import { SolidDocument, turtleToQuadsSync } from '@noeldemartin/solid-utils';
import { fakeContainerUrl, fakeDocumentUrl } from '@noeldemartin/testing';
import { setRDFPrefixAliases } from 'soukai-bis/lib/rdf-prefix-aliases';
import { isBootedModelInstance } from 'soukai-bis/models/registry';
import MoviesCollectionWithHistory from 'soukai-bis/testing/stubs/MoviesCollectionWithHistory';
import { describe, expect, it } from 'vite-plus/test';

import { getBackfillOperations, getDocumentOperations } from './backfill';
import BackfillMovie from './testing/stubs/BackfillMovie';

describe('Backfill untracked changes', () => {
    const documentUrl = fakeDocumentUrl();
    const resourceUrl = `${documentUrl}#it`;

    it('ignores resources without operations', async () => {
        const operations = await backfill(`
            <#it> a schema:Movie ; schema:name "Changed" .
            ${metadataTurtle()}
        `);

        expect(operations).toHaveLength(0);
    });

    it('emits inception operations for resources with only lifecycle operations', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie ; schema:name "Original" .
                ${metadataTurtle()}
                ${operationTurtle('delete', null, null, '2021-02-01', 'DeleteOperation')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(1);
        expect(isBootedModelInstance(operations[0], 'SetPropertyOperation')).toBe(true);
        expect(operations[0]?.property).toEqual('https://schema.org/name');
        expect(operations[0]?.date).toEqual(new Date('2021-01-01T00:00:00.000Z'));
    });

    it('ignores resources without metadata', async () => {
        const operations = await backfill(`
            <#it> a schema:Movie ; schema:name "Changed" .
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
        `);

        expect(operations).toHaveLength(0);
    });

    it('ignores resources matching their operations', async () => {
        const operations = await backfill(`
            <#it> a schema:Movie ; schema:name "Original" .
            ${metadataTurtle()}
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
        `);

        expect(operations).toHaveLength(0);
    });

    it('sets changed properties using the last modified date', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie ; schema:name "Changed" .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(1);

        const [operation] = operations;

        expect(isBootedModelInstance(operation, 'SetPropertyOperation')).toBe(true);
        expect(operation?.property).toEqual('https://schema.org/name');
        expect(operation?.date).toEqual(new Date('2021-06-01T00:00:00.000Z'));
        expect(isBootedModelInstance(operation, 'SetPropertyOperation') && operation.values[0]?.value).toEqual(
            'Changed',
        );
        expect(operation?.url).toMatch(new RegExp(`^${resourceUrl}-operation-[0-9a-f]{32}$`));
    });

    it('dates operations after the latest operation when last modified is not later', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie ; schema:name "Changed" .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
                ${operationTurtle('delete', null, null, '2021-02-01', 'DeleteOperation')}
            `,
            '2021-01-15T00:00:00.000Z',
        );

        expect(operations.map((operation) => operation.date)).toEqual([new Date('2021-02-01T00:00:00.001Z')]);
    });

    it('dates operations after the latest operation without last modified', async () => {
        const operations = await backfill(`
            <#it> a schema:Movie ; schema:name "Changed" .
            ${metadataTurtle()}
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
        `);

        expect(operations.map((operation) => operation.date)).toEqual([new Date('2021-01-01T00:00:00.001Z')]);
    });

    it('unsets removed properties', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(1);
        expect(isBootedModelInstance(operations[0], 'UnsetPropertyOperation')).toBe(true);
        expect(operations[0]?.property).toEqual('https://schema.org/name');
    });

    it('emits inception operations for managed properties without operations except rdf:type', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie, schema:CreativeWork ; schema:name "Original" ; schema:about "Untracked" .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations.map((operation) => operation.property)).toEqual(['https://schema.org/about']);
        expect(operations.map((operation) => operation.date)).toEqual([new Date('2021-01-01T00:00:00.000Z')]);
    });

    it('ignores unmanaged properties without operations', async () => {
        const operations = await backfill(
            `
                <#it>
                    a schema:Movie ;
                    schema:name "Original" ;
                    <http://purl.org/dc/terms/created> "2020-09-23T18:59:30Z"^^xsd:dateTime .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(0);
    });

    it('backfills unmanaged properties that already have operations', async () => {
        const operations = await backfill(
            `
                <#it>
                    a schema:Movie ;
                    schema:name "Original" ;
                    schema:description "Changed by non-CRDT app" .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
                ${operationTurtle('description', 'schema:description', '"Original description"', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(1);

        const [operation] = operations;

        expect(isBootedModelInstance(operation, 'SetPropertyOperation')).toBe(true);
        expect(operation?.property).toEqual('https://schema.org/description');
        expect(isBootedModelInstance(operation, 'SetPropertyOperation') && operation.values[0]?.value).toEqual(
            'Changed by non-CRDT app',
        );
    });

    it('resolves array operations before comparing', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie ; schema:keywords "a", "c" .
                ${metadataTurtle()}
                ${operationTurtle('set', 'schema:keywords', '"a", "b"', '2021-01-01')}
                ${operationTurtle('remove', 'schema:keywords', '"b"', '2021-01-02', 'RemovePropertyOperation')}
                ${operationTurtle('add', 'schema:keywords', '"c"', '2021-01-03', 'AddPropertyOperation')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(0);
    });

    it('ignores properties with blank nodes', async () => {
        const operations = await backfill(
            `
                <#it> a schema:Movie ; schema:name "Original" ; schema:director [ schema:name "Coralie" ] .
                ${metadataTurtle()}
                ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
                ${operationTurtle('director', 'schema:director', '[ schema:name "Coralie" ]', '2021-01-01')}
            `,
            '2021-06-01T00:00:00.000Z',
        );

        expect(operations).toHaveLength(0);
    });

    it('ignores tombstoned resources', async () => {
        const operations = await backfill(`
            <#it> a schema:Movie ; schema:name "Changed" .
            ${metadataTurtle()}
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}

            <#it-tombstone>
                a crdt:Tombstone ;
                crdt:resource <#it> ;
                crdt:deletedAt "2021-03-01T00:00:00.000Z"^^xsd:dateTime .
        `);

        expect(operations).toHaveLength(0);
    });

    it('compares properties stored under prefix aliases', async () => {
        setRDFPrefixAliases({ 'https://schema.org/': 'http://schema.org/' });

        const operations = await backfill(`
            <#it> a schema:Movie ; <http://schema.org/name> "Original" .
            ${metadataTurtle()}
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
        `);

        expect(operations).toHaveLength(0);
    });

    it('mints the same operations in different clients', async () => {
        const turtle = `
            <#it> a schema:Movie ; schema:name "Changed" .
            ${metadataTurtle()}
            ${operationTurtle('name', 'schema:name', '"Original"', '2021-01-01')}
        `;

        const [first] = await backfill(turtle, '2021-06-01T00:00:00.000Z');
        const [second] = await backfill(turtle, '2021-06-01T00:00:00.000Z');

        expect(first?.url).toBeDefined();
        expect(first?.url).toEqual(second?.url);
    });

    it('ignores ldp:contains triples and operations on containers', async () => {
        const containerUrl = fakeContainerUrl();
        const quads = turtleToQuadsSync(
            `
                @prefix ldp: <http://www.w3.org/ns/ldp#> .
                @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <>
                    a ldp:Container, ldp:BasicContainer ;
                    rdfs:label "Movies" ;
                    ldp:contains <${containerUrl}movie-1>, <${containerUrl}movie-2> .

                <#metadata>
                    a crdt:Metadata ;
                    crdt:resource <> ;
                    crdt:createdAt "2021-01-01T00:00:00.000Z"^^xsd:dateTime .

                <#op-label>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <> ;
                    crdt:property rdfs:label ;
                    crdt:value "Movies" ;
                    crdt:date "2021-01-01T00:00:00.000Z"^^xsd:dateTime .

                <#op-contains>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <> ;
                    crdt:property ldp:contains ;
                    crdt:value <${containerUrl}movie-1> ;
                    crdt:date "2021-01-01T00:00:00.000Z"^^xsd:dateTime .
            `,
            { baseIRI: containerUrl },
        );
        const document = new SolidDocument(containerUrl, quads);
        const operations = getBackfillOperations(
            document,
            await getDocumentOperations(document),
            [containerUrl],
            [MoviesCollectionWithHistory],
        );

        expect(operations).toHaveLength(0);
    });

    async function backfill(turtle: string, lastModified?: string) {
        const quads = turtleToQuadsSync(
            `
                @prefix schema: <https://schema.org/> .
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                ${turtle}
            `,
            { baseIRI: documentUrl },
        );
        const headers = new Headers(lastModified ? { 'Last-Modified': new Date(lastModified).toUTCString() } : {});
        const document = new SolidDocument(documentUrl, quads, { headers });

        return getBackfillOperations(document, await getDocumentOperations(document), [resourceUrl], [BackfillMovie]);
    }

    function metadataTurtle(): string {
        return `
            <#it-metadata>
                a crdt:Metadata ;
                crdt:resource <#it> ;
                crdt:createdAt "2021-01-01T00:00:00.000Z"^^xsd:dateTime ;
                crdt:updatedAt "2021-01-01T00:00:00.000Z"^^xsd:dateTime .
        `;
    }

    function operationTurtle(
        name: string,
        property: string | null,
        values: string | null,
        day: string,
        type: string = 'SetPropertyOperation',
    ): string {
        return `
            <#it-operation-${name}>
                a crdt:${type} ;
                crdt:resource <#it> ;
                ${property ? `crdt:property ${property} ;` : ''}
                ${values ? `crdt:value ${values} ;` : ''}
                crdt:date "${day}T00:00:00.000Z"^^xsd:dateTime .
        `;
    }
});
