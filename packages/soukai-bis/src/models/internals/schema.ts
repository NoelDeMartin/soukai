import { RDFNamedNode, expandIRI } from '@noeldemartin/solid-utils';
import { arrayFilter, arrayUnique } from '@noeldemartin/utils';
import type { NamedNode } from '@rdfjs/types';
import InvalidModelDefinitionError from 'soukai-bis/errors/InvalidModelDefinitionError';
import { FOAF_PRIMARY_TOPIC, SCHEMA_MAIN_ENTITY_OF_PAGE } from 'soukai-bis/lib/internals/rdf';
import { InvalidationStrategies } from 'soukai-bis/models/computed-attributes/ComputedAttribute';
import { allOf } from 'soukai-bis/models/matching/fluent';
import type { RDFClassesDefinition } from 'soukai-bis/models/matching/fluent';
import RDFClassesMatcher from 'soukai-bis/models/matching/RDFClassesMatcher';
import type Model from 'soukai-bis/models/Model';
import HasOneRelation from 'soukai-bis/models/relations/HasOneRelation';
import OperationsRelation from 'soukai-bis/models/relations/OperationsRelation';
import { SchemaRelationDefinition } from 'soukai-bis/models/relations/utils/schema';
import type { SchemaRelations } from 'soukai-bis/models/relations/utils/schema';
import type {
    Schema,
    SchemaComputed,
    SchemaConfig,
    SchemaDocumentLinks,
    SchemaFields,
    SchemaHooks,
    SchemaSlug,
    SchemaTimestamps,
    SchemaTombstone,
    TimestampField,
} from 'soukai-bis/models/schema';
import type { ModelConstructor } from 'soukai-bis/models/types';
import { deepMeta, rdfProperties } from 'soukai-bis/zod/soukai';
import { object, url } from 'zod';

const TIMESTAMP_FIELDS: TimestampField[] = ['createdAt', 'updatedAt'];

function getRDFClassesDefinition(config: SchemaConfig): RDFClassesDefinition {
    if (!config.rdfClasses || Array.isArray(config.rdfClasses)) {
        return allOf(arrayFilter([config.rdfClass, ...(config.rdfClasses ?? [])]));
    }

    if (config.rdfClass && config.rdfClasses.match === 'any') {
        throw new InvalidModelDefinitionError("Can't define a schema using both rdfClass and anyOf() in rdfClasses.");
    }

    return config.rdfClass ? allOf([config.rdfClass, ...config.rdfClasses.classes]) : config.rdfClasses;
}

function parseSchemaSlug<TFields extends SchemaFields>(fields: TFields): SchemaSlug<TFields> | undefined {
    for (const [field, definition] of Object.entries(fields)) {
        const containerSlug = deepMeta(definition, 'rdfContainerSlug');
        const documentSlug = deepMeta(definition, 'rdfSlug');

        if (containerSlug) {
            return {
                type: 'container',
                field,
                documentSlug: containerSlug.documentSlug ?? 'index',
            };
        }

        if (!documentSlug) {
            continue;
        }

        return {
            type: 'document',
            field,
        };
    }
}

function parseSchemaTimestamps(timestamps: SchemaTimestamps): TimestampField[] | false {
    if (typeof timestamps === 'boolean') {
        return timestamps && [...TIMESTAMP_FIELDS];
    }

    const invalidField = timestamps.find((field) => !TIMESTAMP_FIELDS.includes(field));

    if (invalidField) {
        throw new InvalidModelDefinitionError(`Invalid timestamp field '${invalidField}'.`);
    }

    return timestamps.length > 0 && TIMESTAMP_FIELDS.filter((field) => timestamps.includes(field));
}

function resolveSchemaTimestamps(config: SchemaConfig, baseSchema?: Schema): TimestampField[] | false {
    if (config.timestamps !== undefined) {
        return parseSchemaTimestamps(config.timestamps);
    }

    if (config.immutable === true) {
        return false;
    }

    return parseSchemaTimestamps(baseSchema?.timestamps ?? true);
}

function resolveSchemaTombstone(config: SchemaConfig, baseSchema?: Schema): SchemaTombstone {
    if (config.tombstone !== undefined) {
        return config.tombstone;
    }

    if (config.history === true) {
        return true;
    }

    if (config.history === false && baseSchema?.history && baseSchema.tombstone === true) {
        return 'auto';
    }

    if (config.immutable === true) {
        return 'auto';
    }

    return baseSchema?.tombstone ?? 'auto';
}

function createDefaultDocumentLinks(): SchemaDocumentLinks {
    return {
        documentToResource: [new RDFNamedNode(FOAF_PRIMARY_TOPIC)],
        resourceToDocument: [new RDFNamedNode(SCHEMA_MAIN_ENTITY_OF_PAGE)],
    };
}

function expandDocumentLinks(links: string[] | undefined, expand: (iri: string) => RDFNamedNode): NamedNode[] {
    return arrayUnique((links ?? []).map((iri) => expand(iri).value)).map((iri) => new RDFNamedNode(iri));
}

function resolveSchemaDocumentLinks(
    config: SchemaConfig,
    baseSchema: Schema | undefined,
    expand: (iri: string) => RDFNamedNode,
): SchemaDocumentLinks {
    if (config.rdfDocumentLinks === false) {
        return { documentToResource: [], resourceToDocument: [] };
    }

    if (config.rdfDocumentLinks === true) {
        return createDefaultDocumentLinks();
    }

    if (config.rdfDocumentLinks) {
        return {
            documentToResource: expandDocumentLinks(config.rdfDocumentLinks.documentToResource, expand),
            resourceToDocument: expandDocumentLinks(config.rdfDocumentLinks.resourceToDocument, expand),
        };
    }

    if (baseSchema) {
        return {
            documentToResource: [...baseSchema.rdfDocumentLinks.documentToResource],
            resourceToDocument: [...baseSchema.rdfDocumentLinks.resourceToDocument],
        };
    }

    return createDefaultDocumentLinks();
}

export function buildSchema<
    TFields extends SchemaFields = {},
    TRelations extends SchemaRelations = {},
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
>(
    config: SchemaConfig<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>,
    baseSchema?: Schema,
): Schema {
    const fields = config.fields ?? ({} as TFields);
    const rdfContext = {
        default: 'http://www.w3.org/ns/solid/terms#',
        ...baseSchema?.rdfContext,
        ...(config.rdfContext ? { default: config.rdfContext } : {}),
        ...(config.rdfContexts ? config.rdfContexts : {}),
    };
    const { default: defaultPrefix, ...extraContext } = rdfContext;
    const relations = { ...baseSchema?.relations, ...config.relations };
    const expand = (iri: string) => new RDFNamedNode(expandIRI(iri, { defaultPrefix, extraContext }));
    const rdfClassesDefinition = getRDFClassesDefinition(config);
    const ownRDFClasses = arrayUnique(rdfClassesDefinition.classes.map((rdfClass) => expand(rdfClass).value));
    const rdfFieldProperties: Record<string, NamedNode[]> = {
        ...baseSchema?.rdfFieldProperties,
        ...Object.fromEntries(
            Object.entries(fields).map(([field, definition]) => [
                field,
                (rdfProperties(definition) ?? [field]).map(expand),
            ]),
        ),
    };
    const immutable = config.immutable ?? baseSchema?.immutable ?? false;
    const history = config.history ?? (config.immutable ? false : (baseSchema?.history ?? false));

    if (immutable && history) {
        throw new InvalidModelDefinitionError("Can't define a schema with both immutable and history enabled.");
    }

    const timestamps = resolveSchemaTimestamps(config, baseSchema);

    if (history && !(timestamps && timestamps.includes('createdAt') && timestamps.includes('updatedAt'))) {
        throw new InvalidModelDefinitionError(
            "Can't define a schema with history enabled without createdAt and updatedAt timestamps.",
        );
    }

    const mintsUrls = config.mintsUrls ?? baseSchema?.mintsUrls ?? true;
    const tombstone = resolveSchemaTombstone(config, baseSchema);

    if (timestamps) {
        relations.metadata = new SchemaRelationDefinition('Metadata', HasOneRelation, {
            foreignKey: 'resourceUrl',
        }).usingSameDocument();
    } else if (baseSchema?.timestamps && !config.relations?.metadata) {
        delete relations.metadata;
    }

    if (history) {
        relations.operations = new SchemaRelationDefinition('Operation', OperationsRelation, {
            foreignKey: 'resourceUrl',
        })
            .usingSameDocument()
            .autoload(false);
    } else if (baseSchema?.history && !config.relations?.operations) {
        delete relations.operations;
    }

    if (tombstone === true) {
        relations.tombstone = new SchemaRelationDefinition('Tombstone', HasOneRelation, {
            foreignKey: 'resourceUrl',
        })
            .usingSameDocument()
            .autoload(false);
    } else if (baseSchema?.tombstone === true && !config.relations?.tombstone) {
        delete relations.tombstone;
    }

    return {
        fields: baseSchema?.fields.extend(fields) ?? object(fields).extend({ url: url().optional() }),
        relations,
        timestamps,
        mintsUrls,
        immutable,
        history,
        tombstone,
        rdfContext,
        computed: {
            ...baseSchema?.computed,
            ...Object.fromEntries(
                Object.entries(config.computed ?? {}).map(([name, definition]) => [
                    name,
                    typeof definition === 'function'
                        ? { invalidationStrategy: InvalidationStrategies.Document, compute: definition }
                        : definition,
                ]),
            ),
        },
        hooks: { ...baseSchema?.hooks, ...(config.hooks as SchemaHooks) },
        slug: parseSchemaSlug(fields) ?? baseSchema?.slug,
        rdfDefaultResourceHash: config.rdfDefaultResourceHash ?? baseSchema?.rdfDefaultResourceHash ?? 'it',
        rdfDocumentLinks: resolveSchemaDocumentLinks(config, baseSchema, expand),
        rdfClasses:
            ownRDFClasses.length > 0
                ? new RDFClassesMatcher(
                      rdfClassesDefinition.match,
                      ownRDFClasses.map((rdfClass) => new RDFNamedNode(rdfClass)),
                  )
                : (baseSchema?.rdfClasses.clone() ?? new RDFClassesMatcher('all', [])),
        rdfFieldProperties,
    };
}

export function createDefaultSchema(): Schema {
    return buildSchema({});
}
