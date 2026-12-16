import { turtleToQuads } from '@noeldemartin/solid-utils';
import { fakeDocumentUrl } from '@noeldemartin/testing';
import { md5 } from '@noeldemartin/utils';
import type { Literal } from '@rdfjs/types';
import { describe, expect, it } from 'vite-plus/test';

import DeleteOperation from './DeleteOperation';
import RestoreOperation from './RestoreOperation';
import SetPropertyOperation from './SetPropertyOperation';
import UnsetPropertyOperation from './UnsetPropertyOperation';

describe('SetPropertyOperation', () => {
    it('preserves types on create from RDF', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const quads = await turtleToQuads(
            `
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix schema: <https://schema.org/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <#date-operation>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <#it> ;
                    crdt:date "2026-07-12T00:00:00.000Z"^^xsd:dateTime ;
                    crdt:property schema:startDate ;
                    crdt:value "2026-07-12T00:00:00.000Z"^^xsd:dateTime .

                <#number-operation>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <#it> ;
                    crdt:date "2026-07-12T00:00:00.000Z"^^xsd:dateTime ;
                    crdt:property schema:age ;
                    crdt:value 42 .

                <#url-operation>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <#it> ;
                    crdt:date "2026-07-12T00:00:00.000Z"^^xsd:dateTime ;
                    crdt:property schema:friend ;
                    crdt:value <#friend> .
            `,
            { baseIRI: documentUrl },
        );

        // Act
        const operations = await SetPropertyOperation.fromRDF(quads).all();

        // Assert
        expect(operations).toHaveLength(3);

        const dateOperation = operations.find((operation) => operation.url === `${documentUrl}#date-operation`);
        expect(dateOperation?.values[0]?.termType).toBe('Literal');
        expect(dateOperation?.values[0]?.value).toBe('2026-07-12T00:00:00.000Z');
        expect((dateOperation?.values[0] as Literal)?.datatype.value).toBe('http://www.w3.org/2001/XMLSchema#dateTime');

        const numberOperation = operations.find((operation) => operation.url === `${documentUrl}#number-operation`);
        expect(numberOperation?.values[0]?.termType).toBe('Literal');
        expect(numberOperation?.values[0]?.value).toBe('42');
        expect((numberOperation?.values[0] as Literal)?.datatype.value).toBe(
            'http://www.w3.org/2001/XMLSchema#integer',
        );

        const urlOperation = operations.find((operation) => operation.url === `${documentUrl}#url-operation`);
        expect(urlOperation?.values[0]?.termType).toBe('NamedNode');
        expect(urlOperation?.values[0]?.value).toBe(`${documentUrl}#friend`);
    });

    it('preserves original terms on create from RDF', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const valuesTurtle = [
            '"Ramen"@en',
            '"Ramen"@ja',
            '"2.0"^^xsd:decimal',
            '"007"^^xsd:integer',
            '"2026-07-12"^^xsd:date',
            '"2026-07-12T10:00:00+02:00"^^xsd:dateTime',
            '"foo"^^<https://example.org/custom>',
            '"text"',
            '<#thing>',
        ];
        const quads = await turtleToQuads(
            `
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix schema: <https://schema.org/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <#operation>
                    a crdt:SetPropertyOperation ;
                    crdt:resource <#it> ;
                    crdt:date "2026-07-12T00:00:00.000Z"^^xsd:dateTime ;
                    crdt:property schema:about ;
                    crdt:value ${valuesTurtle.join(', ')} .
            `,
            { baseIRI: documentUrl },
        );
        const originalValues = quads
            .filter((quad) => quad.predicate.value === 'https://vocab.noeldemartin.com/crdt/value')
            .map((quad) => quad.object);

        // Act
        const operation = await SetPropertyOperation.fromRDF(quads).find(`${documentUrl}#operation`);

        // Assert
        expect(originalValues).toHaveLength(valuesTurtle.length);
        expect(operation?.values).toHaveLength(originalValues.length);

        for (const value of originalValues) {
            expect(operation?.values.some((operationValue) => operationValue.equals(value))).toBe(true);
        }
    });

    it('mints urls from content', () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const date = new Date('2026-07-12T00:00:00.000Z');
        const createOperation = (resourceUrl: string, value: unknown[], isNamedNode: boolean = false) =>
            new SetPropertyOperation({
                resourceUrl,
                property: 'https://schema.org/name',
                value,
                date,
            }).setNamedNode(isNamedNode);

        // Act
        const operation = createOperation(`${documentUrl}#it`, ['Alice', 'Bob']);
        const url = operation.mintUrl();

        // Assert
        const expectedHash = md5(
            [
                `<${documentUrl}#it-operation> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/SetPropertyOperation> .\n`,
                `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/date> "2026-07-12T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`,
                `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/property> <https://schema.org/name> .\n`,
                `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/resource> <${documentUrl}#it> .\n`,
                `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/value> "Alice" .\n`,
                `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/value> "Bob" .\n`,
            ].join(''),
        );

        expect(url).toEqual(`${documentUrl}#it-operation-${expectedHash}`);
        expect(createOperation(`${documentUrl}#it`, ['Bob', 'Alice']).mintUrl()).toEqual(url);
        expect(createOperation(`${documentUrl}#it`, ['Alice']).mintUrl()).not.toEqual(url);
        expect(createOperation(`${documentUrl}#it`, ['Alice', 'Bob'], true).mintUrl()).not.toEqual(url);
        expect(createOperation(documentUrl, ['Alice', 'Bob']).mintUrl()).toEqual(
            `${documentUrl}#operation-${md5(
                [
                    `<${documentUrl}#operation> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/SetPropertyOperation> .\n`,
                    `<${documentUrl}#operation> <https://vocab.noeldemartin.com/crdt/date> "2026-07-12T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`,
                    `<${documentUrl}#operation> <https://vocab.noeldemartin.com/crdt/property> <https://schema.org/name> .\n`,
                    `<${documentUrl}#operation> <https://vocab.noeldemartin.com/crdt/resource> <${documentUrl}> .\n`,
                    `<${documentUrl}#operation> <https://vocab.noeldemartin.com/crdt/value> "Alice" .\n`,
                    `<${documentUrl}#operation> <https://vocab.noeldemartin.com/crdt/value> "Bob" .\n`,
                ].join(''),
            )}`,
        );
    });

    it('sorts hashed values by code point', () => {
        // Arrange
        const resourceUrl = `${fakeDocumentUrl()}#it`;
        const astralValue = '\u{1F600}';
        const highBmpValue = '\uFF01';
        const operation = new SetPropertyOperation({
            resourceUrl,
            property: 'https://schema.org/name',
            value: [astralValue, highBmpValue],
            date: new Date('2026-07-12T00:00:00.000Z'),
        });

        // Act
        const url = operation.mintUrl();

        // Assert
        const expectedHash = md5(
            [
                `<${resourceUrl}-operation> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/SetPropertyOperation> .\n`,
                `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/date> "2026-07-12T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`,
                `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/property> <https://schema.org/name> .\n`,
                `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/resource> <${resourceUrl}> .\n`,
                `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/value> "${highBmpValue}" .\n`,
                `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/value> "${astralValue}" .\n`,
            ].join(''),
        );

        expect(url).toEqual(`${resourceUrl}-operation-${expectedHash}`);
    });

    it('mints unset property urls from content', () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const operation = new UnsetPropertyOperation({
            resourceUrl: `${documentUrl}#it`,
            property: 'https://schema.org/name',
            date: new Date('2026-07-12T00:00:00.000Z'),
        });

        // Act
        const url = operation.mintUrl();

        // Assert
        expect(url).toEqual(
            `${documentUrl}#it-operation-${md5(
                [
                    `<${documentUrl}#it-operation> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/UnsetPropertyOperation> .\n`,
                    `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/date> "2026-07-12T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`,
                    `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/property> <https://schema.org/name> .\n`,
                    `<${documentUrl}#it-operation> <https://vocab.noeldemartin.com/crdt/resource> <${documentUrl}#it> .\n`,
                ].join(''),
            )}`,
        );
    });

    it('mints different urls for different operation types', () => {
        // Arrange
        const resourceUrl = `${fakeDocumentUrl()}#it`;
        const date = new Date('2026-07-12T00:00:00.000Z');

        // Act
        const urls = [
            new DeleteOperation({ resourceUrl, date }).mintUrl(),
            new RestoreOperation({ resourceUrl, date }).mintUrl(),
        ];

        // Assert
        expect(urls[0]).not.toEqual(urls[1]);
        expect(urls[0]).toEqual(
            `${resourceUrl}-operation-${md5(
                [
                    `<${resourceUrl}-operation> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/DeleteOperation> .\n`,
                    `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/date> "2026-07-12T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`,
                    `<${resourceUrl}-operation> <https://vocab.noeldemartin.com/crdt/resource> <${resourceUrl}> .\n`,
                ].join(''),
            )}`,
        );
    });
});
