import { isJsonLDGraph } from '@noeldemartin/solid-utils';
import type { JsonLD, JsonLDGraph } from '@noeldemartin/solid-utils';
import type { Quad, Quad_Object, Quad_Predicate } from '@rdfjs/types';
import {
    LDP_BASIC_CONTAINER_OBJECT,
    LDP_CONTAINER_OBJECT,
    LDP_CONTAINS_PREDICATE,
    RDF_TYPE_PREDICATE,
} from 'soukai-bis/lib/internals/rdf';

const EMPTY_PREDICATES: readonly Quad_Predicate[] = [];
const CONTAINER_PREDICATES: readonly Quad_Predicate[] = [LDP_CONTAINS_PREDICATE];
const CONTAINER_TYPES: readonly Quad_Object[] = [LDP_CONTAINER_OBJECT, LDP_BASIC_CONTAINER_OBJECT];

function getContainerChildrenUrls(quads: Quad[]): Set<string> {
    return new Set(
        quads.filter((quad) => quad.predicate.equals(LDP_CONTAINS_PREDICATE)).map((quad) => quad.object.value),
    );
}

function getServerManagedPredicates(options: ServerManagedOptions): readonly Quad_Predicate[] {
    return options.isContainer ? CONTAINER_PREDICATES : EMPTY_PREDICATES;
}

function isServerManagedContainerType(term: Quad_Object): boolean {
    return getServerManagedContainerTypes().some((managed) => term.equals(managed));
}

export interface ServerManagedOptions {
    isContainer: boolean;
}

export interface FilterServerManagedOptions extends ServerManagedOptions {
    keepContainerTypes?: boolean;
}

export function getServerManagedContainerTypes(): readonly Quad_Object[] {
    return CONTAINER_TYPES;
}

export function hasServerManagedPredicates(options: ServerManagedOptions): boolean {
    return getServerManagedPredicates(options).length > 0;
}

export function isServerManagedPredicate(predicate: Quad_Predicate, options: ServerManagedOptions): boolean {
    return getServerManagedPredicates(options).some((managed) => predicate.equals(managed));
}

export function filterServerManagedQuads(quads: Quad[], options: FilterServerManagedOptions): Quad[] {
    if (!options.isContainer) {
        return quads;
    }

    const childrenUrls = getContainerChildrenUrls(quads);

    return quads.filter((quad) => {
        if (isServerManagedPredicate(quad.predicate, options) || childrenUrls.has(quad.subject.value)) {
            return false;
        }

        if (quad.predicate.equals(RDF_TYPE_PREDICATE) && isServerManagedContainerType(quad.object)) {
            return !!options.keepContainerTypes;
        }

        return true;
    });
}

export function removeServerManagedProperties(graph: JsonLD | JsonLDGraph, options: ServerManagedOptions): void {
    const predicates = getServerManagedPredicates(options);

    if (predicates.length === 0) {
        return;
    }

    if (isJsonLDGraph(graph)) {
        for (const resource of graph['@graph']) {
            removeServerManagedProperties(resource, options);
        }

        return;
    }

    for (const predicate of predicates) {
        delete graph[predicate.value];
    }
}
