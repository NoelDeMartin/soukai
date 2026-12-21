import { invade, isArray, isObject, objectDeepClone, objectWithout, required } from '@noeldemartin/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { parseIDBTerm, serializeIDBTerm } from 'soukai-bis/lib/internals/idb-quads';
import type { IDBTerm } from 'soukai-bis/lib/internals/idb-quads';
import { isPropertyValueOperation } from 'soukai-bis/models/crdts/helpers';
import { canonicalModel, getSchema } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import { requireBootedModel } from 'soukai-bis/models/registry';
import type Relation from 'soukai-bis/models/relations/Relation';
import { getRelatedClasses } from 'soukai-bis/models/relations/utils';
import { isMultiModelRelation, isSingleModelRelation } from 'soukai-bis/models/relations/utils/helpers';
import {
    MODELS_IN_OTHER_DOCUMENT_IDS,
    MODELS_IN_SAME_DOCUMENT,
    MODEL_IN_OTHER_DOCUMENT_ID,
    MODEL_IN_SAME_DOCUMENT,
    NEW_MODEL,
    NEW_MODELS,
} from 'soukai-bis/models/relations/utils/internals';
import type { LegacyTimestamps, ModelConstructor } from 'soukai-bis/models/types';
import { deepMeta, unwrapType } from 'soukai-bis/zod/soukai';
import { isUrlField } from 'soukai-bis/zod/utils';
import { ZodArray } from 'zod';
import type { SomeType } from 'zod/v4/core';

const urlFieldsCache = new WeakMap<SomeType, Set<string>>();

function invaded(model: Model) {
    return invade(model, [
        '_relations',
        '_legacyTimestamps',
        '_computedAttributes',
        '_staleRDFProperties',
        '_rdfPrefixAliases',
        '_malformedAttributes',
        '_attributeLanguages',
        '_originalAttributeLanguages',
        '_attributeTranslations',
        '_originalAttributeTranslations',
        'restoreComputedAttributes',
    ]);
}

function getUrlFields(modelClass: ModelConstructor): Set<string> {
    const fieldsSchema = getSchema(modelClass).fields;
    const cached = urlFieldsCache.get(fieldsSchema);

    if (cached) {
        return cached;
    }

    const fields = Object.entries(fieldsSchema.def.shape)
        .filter(([, definition]) => isUrlField(definition))
        .map(([field]) => field);
    const urlFields = new Set(fields);

    urlFieldsCache.set(fieldsSchema, urlFields);

    return urlFields;
}

function mapUrls(
    modelClass: ModelConstructor,
    attributes: Record<string, unknown>,
    map: (url: string) => string,
): Record<string, unknown> {
    const urlFields = getUrlFields(modelClass);
    const mapped = { ...attributes };

    for (const [field, value] of Object.entries(attributes)) {
        if (!urlFields.has(field)) {
            continue;
        }

        if (Array.isArray(value)) {
            mapped[field] = value.map((item) => (typeof item === 'string' ? map(item) : item));
        } else if (typeof value === 'string') {
            mapped[field] = map(value);
        }
    }

    return mapped;
}

function relativeUrl(url: string, documentUrl: string): string {
    if (url === documentUrl) {
        return '';
    }

    if (url.startsWith(`${documentUrl}#`)) {
        return url.slice(documentUrl.length);
    }

    return url;
}

function absoluteUrl(url: string, documentUrl: string): string {
    if (url === '') {
        return documentUrl;
    }

    if (url.startsWith('#')) {
        return documentUrl + url;
    }

    return url;
}

function isSerializedModel(value: unknown): value is SerializedModel {
    return isObject(value) && isArray(value.nodes);
}

function nullOrUndefined(value: unknown): null | undefined {
    return value === null ? null : undefined;
}

function serializeComputedAttributes(model: Model, options: SerializeModelOptions): Record<string, unknown> {
    const computed: Record<string, unknown> = {};

    for (const [name, computedAttribute] of Object.entries(invaded(model)._computedAttributes)) {
        if (
            computedAttribute.value === undefined ||
            (options.documentSnapshot && computedAttribute.invalidationStrategy === 'container')
        ) {
            continue;
        }

        computed[name] = computedAttribute.value;
    }

    return computed;
}

function hasRelationState(relation: Relation): boolean {
    if (relation.loaded || relation.documentModelsLoaded) {
        return true;
    }

    if (isSingleModelRelation(relation)) {
        return !!(relation[MODEL_IN_SAME_DOCUMENT] || relation[MODEL_IN_OTHER_DOCUMENT_ID]);
    }

    if (isMultiModelRelation(relation)) {
        return !!(relation[MODELS_IN_SAME_DOCUMENT] || relation[MODELS_IN_OTHER_DOCUMENT_IDS]);
    }

    return false;
}

function serializeModelNode(
    model: Model,
    serialized: SerializedModel,
    indexes: Map<Model, number>,
    options: SerializeModelOptions,
): number {
    const existingIndex = indexes.get(model);

    if (existingIndex !== undefined) {
        return existingIndex;
    }

    if (model.isDirty(undefined, true)) {
        throw new SoukaiError(`Can't serialize dirty ${model.static().modelName} model, save it first`);
    }

    const index = serialized.nodes.length;
    const invadedModel = invaded(model);
    const documentUrl = serialized.documentUrl;
    const sourceDocumentUrl = model.getSourceDocumentUrl();
    const attributes = model.getAttributes();
    const computed = serializeComputedAttributes(model, options);
    const node: SerializedModelNode = {
        modelName: model.static().modelName,
        attributes: documentUrl
            ? mapUrls(model.static(), attributes, (url) => relativeUrl(url, documentUrl))
            : attributes,
    };

    if (!model.exists()) {
        node.exists = false;
    }

    if (!model.documentExists()) {
        node.documentExists = false;
    }

    if (documentUrl) {
        if (sourceDocumentUrl !== documentUrl) {
            node.sourceDocumentUrl = sourceDocumentUrl && relativeUrl(sourceDocumentUrl, documentUrl);
        }
    } else if (sourceDocumentUrl) {
        node.sourceDocumentUrl = sourceDocumentUrl;
    }

    if (invadedModel._legacyTimestamps) {
        node.legacyTimestamps = invadedModel._legacyTimestamps;
    }

    if (invadedModel._staleRDFProperties) {
        node.staleRDFProperties = Array.from(invadedModel._staleRDFProperties);
    }

    if (invadedModel._malformedAttributes) {
        node.malformedAttributes = Array.from(invadedModel._malformedAttributes);
    }

    if (invadedModel._rdfPrefixAliases) {
        node.rdfPrefixAliases = {
            classes: invadedModel._rdfPrefixAliases.classes,
            properties: Array.from(invadedModel._rdfPrefixAliases.properties),
        };
    }

    if (invadedModel._attributeLanguages) {
        node.attributeLanguages = objectDeepClone(invadedModel._attributeLanguages);
    }

    if (invadedModel._attributeTranslations) {
        node.attributeTranslations = objectDeepClone(invadedModel._attributeTranslations);
    }

    if (
        isPropertyValueOperation(model) &&
        model.values.some((value) => value.termType === 'Literal' && Boolean(value.language))
    ) {
        node.operationValues = model.values.map(serializeIDBTerm);
    }

    if (Object.keys(computed).length > 0) {
        node.computed = computed;
    }

    indexes.set(model, index);
    serialized.nodes.push(node);

    for (const [name, relation] of Object.entries(invadedModel._relations)) {
        if (!hasRelationState(relation)) {
            continue;
        }

        (node.relations ??= {})[name] = compactRelation(serializeRelation(relation, serialized, indexes, options));
    }

    return index;
}

function serializeRelation(
    relation: Relation,
    serialized: SerializedModel,
    indexes: Map<Model, number>,
    options: SerializeModelOptions,
): SerializedRelation {
    const serializedRelation: SerializedRelation = { documentModelsLoaded: relation.documentModelsLoaded };
    const serializeRelatedModel = (model: Model) => serializeModelNode(model, serialized, indexes, options);
    const serializeOptionalModel = (model?: Model | null) => (model ? serializeRelatedModel(model) : undefined);
    const serializeOptionalModels = (models?: Model[]) => models?.map(serializeRelatedModel);

    if (isSingleModelRelation(relation)) {
        const related = relation.related;

        if (related !== undefined) {
            serializedRelation.related = related && serializeRelatedModel(related);
        }

        serializedRelation.modelInSameDocument = serializeOptionalModel(relation[MODEL_IN_SAME_DOCUMENT]);
        serializedRelation.modelInOtherDocumentId = relation[MODEL_IN_OTHER_DOCUMENT_ID];
    }

    if (isMultiModelRelation(relation)) {
        const related = relation.related;

        if (related !== undefined) {
            serializedRelation.related = related && related.map(serializeRelatedModel);
        }

        serializedRelation.modelsInSameDocument = serializeOptionalModels(relation[MODELS_IN_SAME_DOCUMENT]);
        serializedRelation.modelsInOtherDocumentIds = relation[MODELS_IN_OTHER_DOCUMENT_IDS];
    }

    return serializedRelation;
}

function compactRelation(relation: SerializedRelation): SerializedRelation | CompactSerializedRelation {
    const { related, documentModelsLoaded, modelInSameDocument, modelsInSameDocument, ...otherDocumentIds } = relation;

    if (
        !documentModelsLoaded ||
        related === undefined ||
        Object.values(otherDocumentIds).some((id) => id !== undefined)
    ) {
        return relation;
    }

    const sameDocument = modelInSameDocument ?? modelsInSameDocument ?? null;
    const matchesSameDocument = Array.isArray(related)
        ? Array.isArray(sameDocument) &&
          related.length === sameDocument.length &&
          related.every((index, i) => sameDocument[i] === index)
        : related === sameDocument;

    return matchesSameDocument ? related : relation;
}

function expandRelation(relation: SerializedRelation | CompactSerializedRelation): SerializedRelation {
    if (relation === null || typeof relation === 'number') {
        return { documentModelsLoaded: true, related: relation, modelInSameDocument: relation ?? undefined };
    }

    if (Array.isArray(relation)) {
        return { documentModelsLoaded: true, related: relation, modelsInSameDocument: relation };
    }

    return relation;
}

function resolveSourceDocumentUrl(sourceDocumentUrl: string | null | undefined, documentUrl?: string): string | null {
    if (!documentUrl) {
        return sourceDocumentUrl ?? null;
    }

    if (sourceDocumentUrl === undefined) {
        return documentUrl;
    }

    return sourceDocumentUrl && absoluteUrl(sourceDocumentUrl, documentUrl);
}

function requireHydratedModel(models: Model[], index: number): Model {
    return required(models[index], `Serialized model with index ${index} is missing`);
}

function restoreRelated(relation: Relation, related: Model | Model[] | null | undefined): void {
    invade(relation, ['_related'])._related = Array.isArray(related)
        ? related.map(canonicalModel)
        : related && canonicalModel(related);
}

function hydrateRelation(relation: Relation, serialized: SerializedRelation, models: Model[]): void {
    const hydrateOptionalModel = (index?: number) =>
        index === undefined ? undefined : requireHydratedModel(models, index);
    const hydrateOptionalModels = (indexes?: number[]) => indexes?.map((index) => requireHydratedModel(models, index));
    const related = serialized.related;

    if (isSingleModelRelation(relation)) {
        relation[NEW_MODEL] = undefined;
        restoreRelated(
            relation,
            typeof related === 'number' ? requireHydratedModel(models, related) : nullOrUndefined(related),
        );
        relation[MODEL_IN_SAME_DOCUMENT] = hydrateOptionalModel(serialized.modelInSameDocument);
        relation[MODEL_IN_OTHER_DOCUMENT_ID] = serialized.modelInOtherDocumentId;
    }

    if (isMultiModelRelation(relation)) {
        relation[NEW_MODELS] = undefined;
        restoreRelated(relation, isArray(related) ? hydrateOptionalModels(related) : nullOrUndefined(related));
        relation[MODELS_IN_SAME_DOCUMENT] = hydrateOptionalModels(serialized.modelsInSameDocument);
        relation[MODELS_IN_OTHER_DOCUMENT_IDS] = serialized.modelsInOtherDocumentIds;
    }

    relation.documentModelsLoaded = serialized.documentModelsLoaded;
}

function describeFieldType(type: SomeType): string {
    if (type instanceof ZodArray) {
        return `array(${describeFieldType(type.def.element)})`;
    }

    const innerType = unwrapType(type);

    return innerType ? `${type._zod.def.type}(${describeFieldType(innerType)})` : type._zod.def.type;
}

function describeSchema(modelClass: ModelConstructor): unknown {
    const schema = getSchema(modelClass);

    return [
        modelClass.modelName,
        schema.rdfClasses.match,
        schema.rdfClasses.classes.map((rdfClass) => rdfClass.value),
        Object.entries(schema.fields.def.shape).map(([field, definition]) => [
            field,
            describeFieldType(definition),
            (schema.rdfFieldProperties[field] ?? []).map((property) => property.value),
            ...(deepMeta(definition, 'rdfLanguage') ? [deepMeta(definition, 'rdfLanguage')] : []),
        ]),
        Object.entries(schema.relations).map(([name, relation]) => [name, relation.relatedModelName, relation.options]),
        Object.entries(schema.computed).map(([name, computed]) => [name, computed.invalidationStrategy]),
    ];
}

export type CompactSerializedRelation = number | number[] | null;

export interface SerializedRelation {
    related?: number | number[] | null;
    documentModelsLoaded: boolean;
    modelInSameDocument?: number;
    modelInOtherDocumentId?: string;
    modelsInSameDocument?: number[];
    modelsInOtherDocumentIds?: string[];
}

export interface SerializeModelOptions {
    documentSnapshot?: boolean;
}

export interface SerializedModelNode {
    modelName: string;
    attributes: Record<string, unknown>;
    exists?: boolean;
    documentExists?: boolean;
    sourceDocumentUrl?: string | null;
    legacyTimestamps?: LegacyTimestamps | null;
    relations?: Record<string, SerializedRelation | CompactSerializedRelation>;
    computed?: Record<string, unknown>;
    staleRDFProperties?: string[] | null;
    rdfPrefixAliases?: { classes: boolean; properties: string[] } | null;
    malformedAttributes?: string[] | null;
    attributeLanguages?: Record<string, string>;
    attributeTranslations?: Record<string, Record<string, string>>;
    operationValues?: IDBTerm[];
}

export interface SerializedModel {
    documentUrl?: string;
    nodes: SerializedModelNode[];
}

const MODEL_SNAPSHOT_KEY_PREFIX = 'models:';

export function getModelSnapshotKey(modelClass: ModelConstructor): string {
    const description = JSON.stringify(getRelatedClasses(modelClass).map(describeSchema));
    let hash = 5381;

    for (let i = 0; i < description.length; i++) {
        hash = ((hash << 5) + hash + description.charCodeAt(i)) | 0;
    }

    return `${MODEL_SNAPSHOT_KEY_PREFIX}${modelClass.modelName}:${(hash >>> 0).toString(36)}`;
}

export function getModelSnapshotKeyPrefix(key: string): string | undefined {
    if (!key.startsWith(MODEL_SNAPSHOT_KEY_PREFIX)) {
        return undefined;
    }

    const separatorIndex = key.indexOf(':', MODEL_SNAPSHOT_KEY_PREFIX.length);

    return separatorIndex === -1 ? undefined : key.slice(0, separatorIndex + 1);
}

export function withoutSnapshotComputedAttributes<T>(snapshot: T): T {
    if (isArray(snapshot)) {
        return snapshot.map(withoutSnapshotComputedAttributes) as T;
    }

    if (!isSerializedModel(snapshot) || !snapshot.nodes.some((node) => node.computed)) {
        return snapshot;
    }

    return {
        ...snapshot,
        nodes: snapshot.nodes.map((node) => (node.computed ? objectWithout(node, ['computed']) : node)),
    };
}

export function serializeModel(model: Model, options: SerializeModelOptions = {}): SerializedModel {
    const documentUrl = options.documentSnapshot ? (model.getSourceDocumentUrl() ?? model.getDocumentUrl()) : null;
    const serialized: SerializedModel = documentUrl ? { documentUrl, nodes: [] } : { nodes: [] };

    serializeModelNode(model, serialized, new Map(), options);

    return serialized;
}

export async function hydrateModel(serialized: SerializedModel): Promise<Model> {
    const documentUrl = serialized.documentUrl;
    const models = serialized.nodes.map((node) => {
        const modelClass = requireBootedModel(node.modelName);
        const attributes = documentUrl
            ? mapUrls(modelClass, node.attributes, (url) => absoluteUrl(url, documentUrl))
            : node.attributes;

        return modelClass.hydrating(() => modelClass.newInstance(attributes, { exists: node.exists ?? true }));
    });

    serialized.nodes.forEach((node, index) => {
        const model = requireHydratedModel(models, index);

        for (const [name, serializedRelation] of Object.entries(node.relations ?? {})) {
            hydrateRelation(model.getRelation(name), expandRelation(serializedRelation), models);
        }
    });

    serialized.nodes.forEach((node, index) => {
        const model = requireHydratedModel(models, index);

        model.setDocumentExists(node.documentExists ?? true);
        model.setSourceDocumentUrl(resolveSourceDocumentUrl(node.sourceDocumentUrl, documentUrl));
        invaded(model)._legacyTimestamps = node.legacyTimestamps ?? null;
        invaded(model)._staleRDFProperties = node.staleRDFProperties ? new Set(node.staleRDFProperties) : null;
        invaded(model)._malformedAttributes = node.malformedAttributes ? new Set(node.malformedAttributes) : null;
        invaded(model)._rdfPrefixAliases = node.rdfPrefixAliases
            ? {
                  classes: node.rdfPrefixAliases.classes,
                  properties: new Set(node.rdfPrefixAliases.properties),
              }
            : null;

        if (node.attributeLanguages) {
            invaded(model)._attributeLanguages = objectDeepClone(node.attributeLanguages);
            invaded(model)._originalAttributeLanguages =
                (node.exists ?? true) ? objectDeepClone(node.attributeLanguages) : null;
        }

        if (node.attributeTranslations) {
            invaded(model)._attributeTranslations = objectDeepClone(node.attributeTranslations);
            invaded(model)._originalAttributeTranslations =
                (node.exists ?? true) ? objectDeepClone(node.attributeTranslations) : null;
        }

        if (node.operationValues && isPropertyValueOperation(model)) {
            model.setValues(node.operationValues.map(parseIDBTerm));
        }

        for (const [name, value] of Object.entries(node.computed ?? {})) {
            model.getComputedAttribute(name).setValue(value);
        }
    });

    await Promise.all(models.map((model) => invaded(model).restoreComputedAttributes()));

    return requireHydratedModel(models, 0);
}
