import { RDFLiteral, RDFNamedNode } from '@noeldemartin/solid-utils';
import { describe, expect, it } from 'vite-plus/test';

import { XSD_INTEGER_TYPE, XSD_STRING, serializeTerm } from './rdf';

describe('RDF helpers', () => {
    it('serializes terms', () => {
        expect(serializeTerm(new RDFNamedNode('https://example.com/alice'))).toBe('<https://example.com/alice>');
        expect(serializeTerm(new RDFLiteral('Alice'))).toBe('"Alice"');
        expect(serializeTerm(new RDFLiteral('Alice', undefined, new RDFNamedNode(XSD_STRING)))).toBe('"Alice"');
        expect(serializeTerm(new RDFLiteral('42', undefined, XSD_INTEGER_TYPE))).toBe(
            '"42"^^<http://www.w3.org/2001/XMLSchema#integer>',
        );
        expect(serializeTerm(new RDFLiteral('Hello', 'en-US'))).toBe('"Hello"@en-us');
    });
});
