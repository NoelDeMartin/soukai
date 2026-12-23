import { RDFNamedNode, frameJsonLD, knownPrefixes, quadsToJsonLD } from '@noeldemartin/solid-utils';
import type { JsonLD } from '@noeldemartin/solid-utils';
import { isObject, objectWithout } from '@noeldemartin/utils';
import type { NamedNode, Quad } from '@rdfjs/types';
import { RDF_TYPE } from 'soukai-bis/lib/internals/rdf';
import type Model from 'soukai-bis/models/Model';

import { getSchema } from './model';
import ModelLinker, { TEMPORARY_INCLUDED_IRI, TEMPORARY_RELATION_IRI_PREFIX } from './ModelLinker';
import type { RelationTerm } from './ModelLinker';
import { serializeToRDF } from './rdf';

const TEMPORARY_MODEL_IRI_PREFIX = 'soukai-model:';

function createPrefixes(models: Model[], quads: Quad[]): Record<string, string> {
    const schemas = models.map((model) => getSchema(model.static()));
    const vocab = schemas[0]?.rdfContext.default ?? '';
    const prefixes: Record<string, string> = { '@vocab': vocab };
    const candidates = [...schemas.map((schema) => schema.rdfContext), knownPrefixes].flatMap((context) =>
        Object.entries(context).filter(([name, url]) => name !== 'default' && /[#/:?]$/.test(url)),
    );

    for (const { predicate, object } of quads) {
        const iri = predicate.value === RDF_TYPE ? object.value : predicate.value;

        if (iri.startsWith(vocab)) {
            continue;
        }

        const candidate = candidates.find(
            ([name, url]) => iri.startsWith(url) && (prefixes[name] === undefined || prefixes[name] === url),
        );

        if (candidate) {
            prefixes[candidate[0]] = candidate[1];
        }
    }

    return prefixes;
}

function compactProperty(property: string, prefixes: Record<string, string>, terms: Map<string, RelationTerm>): string {
    for (const [name, url] of Object.entries(prefixes)) {
        if (!property.startsWith(url)) {
            continue;
        }

        const localName = property.slice(url.length);

        if (name !== '@vocab') {
            return `${name}:${localName}`;
        }

        const isDefinedInContext = localName in prefixes || terms.has(localName);

        return isDefinedInContext ? property : localName;
    }

    return property;
}

function countIds(value: unknown, counts: Map<unknown, number> = new Map()): Map<unknown, number> {
    if (Array.isArray(value)) {
        value.forEach((item) => countIds(item, counts));
    } else if (isObject(value)) {
        counts.set(value['@id'], (counts.get(value['@id']) ?? 0) + 1);
        Object.values(value).forEach((item) => countIds(item, counts));
    }

    return counts;
}

function restoreIds(value: unknown, ids: Map<unknown, string | undefined>): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => restoreIds(item, ids));
    }

    if (!isObject(value)) {
        return value;
    }

    return Object.fromEntries(
        Object.entries(value)
            .map(([key, item]) => {
                if (key === '@id') {
                    return [key, ids.has(item) ? ids.get(item) : item];
                }

                return [key === TEMPORARY_INCLUDED_IRI ? '@included' : key, restoreIds(item, ids)];
            })
            .filter(([, item]) => item !== undefined),
    );
}

export interface SerializeToFramedJsonLDOptions {
    ids?: boolean;
}

export async function serializeToFramedJsonLD(
    models: Model[],
    options: SerializeToFramedJsonLDOptions = {},
): Promise<JsonLD> {
    const subjects = models.map((_, index) => new RDFNamedNode(`${TEMPORARY_MODEL_IRI_PREFIX}${index}`));
    const modelQuads = serializeToRDF(models, { createSubject: (index) => subjects[index] as NamedNode });
    const prefixes = createPrefixes(models, modelQuads);
    const linker = new ModelLinker(models, subjects, modelQuads, prefixes);
    const quads = linker.linkFromFirstModel();
    const relationTerms = Array.from(linker.terms.entries());
    const framed = await frameJsonLD(await quadsToJsonLD(quads), {
        '@id': `${TEMPORARY_MODEL_IRI_PREFIX}0`,
        '@context': {
            ...prefixes,
            ...Object.fromEntries(
                relationTerms.map(([term, { multiple }]) => [
                    term,
                    { '@id': `${TEMPORARY_RELATION_IRI_PREFIX}${term}`, ...(multiple ? { '@container': '@set' } : {}) },
                ]),
            ),
        },
    });
    const idCounts = countIds(framed);
    const ids = new Map(
        models.map((model, index) => {
            const id = `${TEMPORARY_MODEL_IRI_PREFIX}${index}`;
            const url = options.ids === false ? undefined : model.url;
            const isReferencedMoreThanOnce = (idCounts.get(id) ?? 0) > 1;

            return [id, url ?? (isReferencedMoreThanOnce ? `_:model${index}` : undefined)];
        }),
    );

    return {
        '@context': {
            ...prefixes,
            ...Object.fromEntries(
                relationTerms.map(([term, { property }]) => [
                    term,
                    { '@reverse': compactProperty(property, prefixes, linker.terms) },
                ]),
            ),
        },
        ...(restoreIds(objectWithout(framed, '@context'), ids) as JsonLD),
    };
}
