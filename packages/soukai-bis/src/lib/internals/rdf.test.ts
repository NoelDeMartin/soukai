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

    it('serializes literals in canonical N-Quads form', () => {
        expect(serializeTerm(new RDFLiteral('say "hi"\\'))).toBe('"say \\"hi\\"\\\\"');
        expect(serializeTerm(new RDFLiteral('a\nb\rc\td\be\ff'))).toBe('"a\\nb\\rc\\td\\be\\ff"');
        expect(serializeTerm(new RDFLiteral('\u0000\u0007\u000B\u001F\u007F'))).toBe(
            '"\\u0000\\u0007\\u000B\\u001F\\u007F"',
        );
        expect(serializeTerm(new RDFLiteral('a\uFFFEb\uFFFFc'))).toBe('"a\\uFFFEb\\uFFFFc"');
        expect(serializeTerm(new RDFLiteral('a\uD83Cb\uDF5Cc\uD83C'))).toBe('"a\\uD83Cb\\uDF5Cc\\uD83C"');
        expect(serializeTerm(new RDFLiteral('🍜'))).toBe('"🍜"');
        expect(serializeTerm(new RDFLiteral('ラーメン 🍜   é'))).toBe('"ラーメン 🍜   é"');
    });
});
