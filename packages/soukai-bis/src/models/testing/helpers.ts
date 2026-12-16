import type { Quad } from '@rdfjs/types';
import { serializeTerm } from 'soukai-bis/lib/internals/rdf';

export function serializeQuadObjects(quads: Quad[] | Quad | null): string[] {
    return [quads ?? []].flat().map((quad) => serializeTerm(quad.object));
}
