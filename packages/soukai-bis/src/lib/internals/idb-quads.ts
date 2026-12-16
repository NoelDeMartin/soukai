import { RDFLiteral, RDFNamedNode, RDFQuad } from '@noeldemartin/solid-utils';
import { tap } from '@noeldemartin/utils';
import type { Quad, Quad_Object } from '@rdfjs/types';
import SoukaiError from 'soukai-bis/errors/SoukaiError';

const nodesCache = new Map<string, RDFNamedNode>();

function serializeObject(quad: Quad): IDBTerm {
    if (quad.object.termType !== 'NamedNode' && quad.object.termType !== 'Literal') {
        throw new SoukaiError(
            `Unsupported object term type in quad IDB serialization: ${quad.object.termType} ` +
                `(at statement: <${quad.subject.value}> <${quad.predicate.value}>)`,
        );
    }

    return serializeIDBTerm(quad.object);
}

function nodeMemo(iri: string): RDFNamedNode {
    return nodesCache.get(iri) ?? tap(new RDFNamedNode(iri), (node) => nodesCache.set(iri, node));
}

export function serializeIDBTerm(object: Quad_Object): IDBTerm {
    if (object.termType === 'NamedNode') {
        return object.value;
    }

    if (object.termType === 'Literal') {
        const literal: IDBTermLiteral = { v: object.value };

        if (object.language) {
            literal.lang = object.language;
        }

        if (object.datatype && object.datatype.value !== 'http://www.w3.org/2001/XMLSchema#string') {
            literal.dt = object.datatype.value;
        }

        return literal;
    }

    throw new SoukaiError(`Unsupported term type in IDB serialization: ${object.termType}`);
}

export function parseIDBTerm(object: IDBTerm): Quad_Object {
    if (typeof object === 'string') {
        return new RDFNamedNode(object);
    }

    const datatypeNode = object.dt ? nodeMemo(object.dt) : undefined;

    return new RDFLiteral(object.v, object.lang, datatypeNode);
}

export type IDBTermIRI = string;
export type IDBTermLiteral = { v: string; dt?: string; lang?: string };
export type IDBTerm = IDBTermIRI | IDBTermLiteral;
export type IDBGraph = Record<string, { p: string; o: IDBTerm }[]>;

export function serializeIDBQuads(quads: Quad[]): IDBGraph {
    const graph: IDBGraph = {};

    for (const quad of quads) {
        if (quad.subject.termType === 'BlankNode' || quad.object.termType === 'BlankNode') {
            throw new SoukaiError(
                'Blank nodes are not supported for quad IDB serialization ' +
                    `(at statement: <${quad.subject.value}> <${quad.predicate.value}>)`,
            );
        }

        const subject = quad.subject.value;
        const predicate = quad.predicate.value;
        const object = serializeObject(quad);

        graph[subject] ??= [];
        graph[subject].push({ p: predicate, o: object });
    }

    return graph;
}

export function parseIDBQuads(serialized: IDBGraph): Quad[] {
    const quads: Quad[] = [];

    for (const [subjectIri, statements] of Object.entries(serialized)) {
        const subjectNode = new RDFNamedNode(subjectIri);

        for (const statement of statements) {
            const predicateNode = nodeMemo(statement.p);
            const objectNode = parseIDBTerm(statement.o);

            quads.push(new RDFQuad(subjectNode, predicateNode, objectNode));
        }
    }

    return quads;
}
