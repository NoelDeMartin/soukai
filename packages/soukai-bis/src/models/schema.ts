import { RDFNamedNode, expandIRI } from '@noeldemartin/solid-utils';
import { arrayFilter, arrayUnique } from '@noeldemartin/utils';
import type { Override } from '@noeldemartin/utils';
import type { NamedNode, Quad } from '@rdfjs/types';
import InvalidModelDefinitionError from 'soukai-bis/errors/InvalidModelDefinitionError';
import { FOAF_PRIMARY_TOPIC, SCHEMA_MAIN_ENTITY_OF_PAGE } from 'soukai-bis/lib/internals/rdf';
import { InvalidationStrategies } from 'soukai-bis/models/computed-attributes/ComputedAttribute';
import type {
    ComputedAttributeCompute,
    InvalidationStrategy,
} from 'soukai-bis/models/computed-attributes/ComputedAttribute';
import type ComputedAttribute from 'soukai-bis/models/computed-attributes/ComputedAttribute';
import { getSchema, SCHEMA } from 'soukai-bis/models/internals/model';
import { deepMeta, rdfProperties } from 'soukai-bis/zod/soukai';
import type { SafeInferObject } from 'soukai-bis/zod/types';
import { object, url } from 'zod';
import type { ZodObject, ZodType, z } from 'zod';

import { allOf } from './matching/fluent';
import type { RDFClassesDefinition } from './matching/fluent';
import RDFClassesMatcher from './matching/RDFClassesMatcher';
import Model from './Model';
import type { ModelConstructorOptions } from './Model';
import HasOneRelation from './relations/HasOneRelation';
import OperationsRelation from './relations/OperationsRelation';
import { SchemaRelationDefinition } from './relations/utils/schema';
import type { SchemaModelRelations, SchemaRelations } from './relations/utils/schema';
import type { ModelConstructor, ModelInstanceType, ModelWithUrl } from './types';
import { isModelClass } from './utils';

declare const SCHEMA_FIELDS_MARKER: unique symbol;
declare const SCHEMA_RELATIONS_MARKER: unique symbol;
declare const SCHEMA_TIMESTAMPS_MARKER: unique symbol;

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
    const TIMESTAMP_FIELDS = Object.values(TimestampFields);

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

export const TimestampFields = {
    CreatedAt: 'createdAt',
    UpdatedAt: 'updatedAt',
} as const;

export type TimestampField = (typeof TimestampFields)[keyof typeof TimestampFields];

export type SchemaTimestamps = boolean | TimestampField[];

export type SchemaTombstone = boolean | 'auto';

export type SchemaTimestampFields<TTimestamps extends SchemaTimestamps> = [TTimestamps] extends [TimestampField[]]
    ? TTimestamps[number]
    : [TTimestamps] extends [false]
      ? never
      : TimestampField;

export type SchemaSlug<TFields extends SchemaFields = SchemaFields> =
    | {
          type: 'document';
          field: string & keyof TFields;
      }
    | {
          type: 'container';
          field: string & keyof TFields;
          documentSlug: string;
      };

export type SchemaDocumentLinksConfig =
    | boolean
    | {
          documentToResource?: string[];
          resourceToDocument?: string[];
      };

export interface SchemaDocumentLinks {
    documentToResource: NamedNode[];
    resourceToDocument: NamedNode[];
}

export type Schema<
    TFields extends SchemaFields = SchemaFields,
    TRelations extends SchemaRelations = SchemaRelations,
> = {
    fields: ZodObject<TFields>;
    relations: TRelations;
    timestamps: TimestampField[] | false;
    mintsUrls: boolean;
    immutable: boolean;
    history: boolean;
    tombstone: SchemaTombstone;
    rdfContext: { default: string } & Record<string, string>;
    rdfClasses: RDFClassesMatcher;
    rdfDefaultResourceHash: string;
    rdfDocumentLinks: SchemaDocumentLinks;
    rdfFieldProperties: Record<keyof TFields, NamedNode[]>;
    computed: Record<string, SchemaComputedAttributeDefinition>;
    hooks: SchemaHooks;
    slug?: SchemaSlug<TFields>;
};

export interface SchemaHookContext {
    quads?: Quad[];
}

export interface SchemaHooks<TModel extends Model = Model, TAttributes = Record<string, unknown>> {
    beforeInitialize?(this: void, attributes: TAttributes, context: SchemaHookContext): void;
    beforeSave?(this: TModel): void | Promise<void>;
}

export type SchemaHookAttributes<
    TFields extends SchemaFields = SchemaFields,
    TBaseClass extends ModelConstructor = typeof Model,
> = Partial<z.input<ZodObject<ExtendedSchemaFields<TFields, TBaseClass>>>> & Record<string, unknown>;

export type SchemaModelInput<
    TFields extends SchemaFields = SchemaFields,
    TBaseClass extends ModelConstructor = typeof Model,
> = (keyof TFields extends never ? {} : z.input<ZodObject<TFields>>) &
    (typeof Model extends TBaseClass ? {} : ConstructorParameters<TBaseClass>[0]) & {
        url?: string;
    };
export type SchemaModelAttributes<T extends SchemaFields = SchemaFields> = keyof T extends never
    ? { url?: string }
    : z.infer<ZodObject<T>> & { url?: string };

export type BaseSchemaFields<TBaseClass> = TBaseClass extends {
    [SCHEMA_FIELDS_MARKER]?: infer TBaseFields extends SchemaFields;
}
    ? TBaseFields
    : {};

export type BaseSchemaRelations<TBaseClass> = TBaseClass extends {
    [SCHEMA_RELATIONS_MARKER]?: infer TBaseRelations extends SchemaRelations;
}
    ? TBaseRelations
    : {};

export type BaseSchemaTimestampFields<TBaseClass> = TBaseClass extends {
    [SCHEMA_TIMESTAMPS_MARKER]?: [infer TBaseTimestampFields extends TimestampField];
}
    ? TBaseTimestampFields
    : TimestampField;

export type SchemaComputed = Record<string, unknown>;
export type SchemaComputedDefinitions<TComputed extends SchemaComputed, TModel extends Model> = {
    [K in keyof TComputed]: SchemaComputedAttributeConfig<TModel, TComputed[K]>;
};
export type SchemaComputedAttributeConfig<TTarget extends Model = Model, TValue = unknown> =
    | ComputedAttributeCompute<TTarget, TValue>
    | { invalidationStrategy: InvalidationStrategy; compute: ComputedAttributeCompute<TTarget, TValue> };
export type SchemaComputedAttributeDefinition = {
    invalidationStrategy: InvalidationStrategy;
    // oxlint-disable-next-line typescript/no-explicit-any
    compute: ComputedAttributeCompute<any, unknown>;
};
export type SchemaModelComputed<T extends SchemaComputed = SchemaComputed> = {
    readonly [K in keyof T]: ComputedAttribute<T[K]>;
};

export type ExtendedSchemaFields<
    TFields extends SchemaFields = SchemaFields,
    TBaseClass extends ModelConstructor = typeof Model,
> = typeof Model extends TBaseClass ? TFields : Override<BaseSchemaFields<TBaseClass>, TFields>;

export type ExtendedSchemaRelations<
    TRelations extends SchemaRelations = SchemaRelations,
    TBaseClass extends ModelConstructor = typeof Model,
> = typeof Model extends TBaseClass ? TRelations : Override<BaseSchemaRelations<TBaseClass>, TRelations>;

export type ExtendedSchemaTimestampFields<
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
> = TTimestamps extends SchemaTimestamps
    ? SchemaTimestampFields<TTimestamps>
    : TImmutable extends true
      ? never
      : BaseSchemaTimestampFields<TBaseClass>;

export type SchemaModel<
    TFields extends SchemaFields = SchemaFields,
    TRelations extends SchemaRelations = SchemaRelations,
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
> = SchemaModelBase<TFields, TRelations, TTimestamps, TBaseClass, TImmutable> &
    SchemaModelRelations<TRelations, SchemaModelBase<TFields, TRelations, TTimestamps, TBaseClass, TImmutable>> &
    SchemaModelComputed<TComputed>;

export type SchemaModelBase<
    TFields extends SchemaFields = SchemaFields,
    TRelations extends SchemaRelations = SchemaRelations,
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
> = (typeof Model extends TBaseClass
    ? Model<
          SchemaModelAttributes<TFields>,
          TRelations,
          ExtendedSchemaTimestampFields<TTimestamps, typeof Model, TImmutable>
      >
    : Model<
          SchemaModelAttributes<ExtendedSchemaFields<TFields, TBaseClass>>,
          ExtendedSchemaRelations<TRelations, TBaseClass>,
          ExtendedSchemaTimestampFields<TTimestamps, TBaseClass, TImmutable>
      > &
          InstanceType<TBaseClass>) &
    SafeInferObject<TFields>;

export type SchemaModelClass<
    TFields extends SchemaFields = SchemaFields,
    TRelations extends SchemaRelations = SchemaRelations,
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
> = Override<
    TBaseClass,
    {
        [SCHEMA_FIELDS_MARKER]?: ExtendedSchemaFields<TFields, TBaseClass>;
        [SCHEMA_RELATIONS_MARKER]?: ExtendedSchemaRelations<TRelations, TBaseClass>;
        [SCHEMA_TIMESTAMPS_MARKER]?: [ExtendedSchemaTimestampFields<TTimestamps, TBaseClass, TImmutable>];

        new (
            attributes?: SchemaModelInput<TFields, TBaseClass>,
            options?: ModelConstructorOptions,
        ): SchemaModel<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>;
        getRelation<K extends string & keyof ExtendedSchemaRelations<TRelations, TBaseClass>>(
            name: K,
        ): ExtendedSchemaRelations<TRelations, TBaseClass>[K];
        newInstance<This>(
            this: This,
            attributes?: SchemaModelInput<TFields, TBaseClass>,
            options?: ModelConstructorOptions,
        ): ModelInstanceType<This>;
        create<This>(
            this: This,
            attributes?: SchemaModelInput<TFields, TBaseClass>,
        ): Promise<ModelWithUrl<ModelInstanceType<This>>>;
        createAt<This>(
            this: This,
            containerUrl: string,
            attributes?: SchemaModelInput<TFields, TBaseClass>,
        ): Promise<ModelWithUrl<ModelInstanceType<This>>>;
    }
>;

export type SchemaFields = Record<string, ZodType>;

export interface SchemaConfig<
    TFields extends SchemaFields = SchemaFields,
    TRelations extends SchemaRelations = {},
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = SchemaTimestamps | undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = boolean | undefined,
> {
    immutable?: TImmutable;
    history?: boolean;
    tombstone?: SchemaTombstone;
    timestamps?: TTimestamps;
    mintsUrls?: boolean;
    rdfContext?: string;
    rdfContexts?: Record<string, string>;
    rdfClass?: string;
    rdfClasses?: string[] | RDFClassesDefinition;
    rdfDefaultResourceHash?: string;
    rdfDocumentLinks?: SchemaDocumentLinksConfig;
    fields?: TFields;
    relations?: TRelations;
    hooks?: SchemaHooks<
        SchemaModel<TFields, TRelations, {}, NoInfer<TTimestamps>, TBaseClass, NoInfer<TImmutable>>,
        SchemaHookAttributes<TFields, TBaseClass>
    >;
    computed?: SchemaComputedDefinitions<
        TComputed,
        NoInfer<SchemaModel<TFields, TRelations, {}, TTimestamps, TBaseClass, TImmutable>>
    >;
}

export function defineSchema<
    TFields extends SchemaFields = {},
    TRelations extends SchemaRelations = {},
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TImmutable extends boolean | undefined = undefined,
>(
    config: SchemaConfig<TFields, TRelations, TComputed, TTimestamps, typeof Model, TImmutable>,
): SchemaModelClass<TFields, TRelations, TComputed, TTimestamps, typeof Model, TImmutable>;
export function defineSchema<
    TFields extends SchemaFields = {},
    TRelations extends SchemaRelations = {},
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
>(
    baseClass: TBaseClass,
    config?: SchemaConfig<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>,
): SchemaModelClass<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>;
export function defineSchema<
    TFields extends SchemaFields = {},
    TRelations extends SchemaRelations = {},
    TComputed extends SchemaComputed = {},
    TTimestamps extends SchemaTimestamps | undefined = undefined,
    TBaseClass extends ModelConstructor = typeof Model,
    TImmutable extends boolean | undefined = undefined,
>(
    baseClassOrConfig: TBaseClass | SchemaConfig<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>,
    configArg?: SchemaConfig<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>,
): SchemaModelClass<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable> {
    const baseClass = isModelClass(baseClassOrConfig) ? baseClassOrConfig : null;
    const baseSchema = baseClass ? getSchema(baseClass) : undefined;
    const config = isModelClass(baseClassOrConfig)
        ? (configArg ??
          ({ fields: {} } as SchemaConfig<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>))
        : baseClassOrConfig;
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

    return class extends (baseClass ?? Model) {
        public static [SCHEMA] = {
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
    } as unknown as SchemaModelClass<TFields, TRelations, TComputed, TTimestamps, TBaseClass, TImmutable>;
}
