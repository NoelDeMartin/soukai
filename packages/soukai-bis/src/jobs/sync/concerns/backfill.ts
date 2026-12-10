import type { SolidDocument } from '@noeldemartin/solid-utils';
import { parseDate } from '@noeldemartin/utils';
import type { Quad_Object, Quad_Subject } from '@rdfjs/types';
import type EngineOperation from 'soukai-bis/engines/operations/EngineOperation';
import { CRDT_CREATED_AT_PREDICATE, RDF_TYPE_PREDICATE } from 'soukai-bis/lib/internals/rdf';
import { normalizeRDFIRI } from 'soukai-bis/lib/internals/rdf-prefix-aliases';
import { getResourceOperationUrls } from 'soukai-bis/models/concerns/crdts';
import { getCoreOperationModels } from 'soukai-bis/models/crdts/core-lazy';
import {
    foldPropertyOperations,
    isPropertyOperation,
    isTrackedHistoryPredicate,
    valuesEqual,
} from 'soukai-bis/models/crdts/helpers';
import type Operation from 'soukai-bis/models/crdts/Operation';
import type PropertyOperation from 'soukai-bis/models/crdts/PropertyOperation';
import { findMetadataSubject } from 'soukai-bis/models/crdts/soft-deletes';
import { getSchema } from 'soukai-bis/models/internals/model';
import { requireBootedModel } from 'soukai-bis/models/registry';
import type { ModelConstructor, ModelWithUrl } from 'soukai-bis/models/types';

import { getNewOperationsDocumentUpdates, getTombstonedResourceUrls } from './document-operations';

interface PropertyState {
    property: string;
    operations: PropertyOperation[];
    values: Quad_Object[];
}

function getLatestDate(operations: Operation[]): Date {
    return new Date(Math.max(...operations.map((operation) => operation.date.getTime())));
}

function getBackfillDate(document: SolidDocument, operations: Operation[]): Date {
    const latestDate = getLatestDate(operations);
    const lastModifiedDate = document.getLastModified();
    const followingDate = new Date(latestDate.getTime() + 1);

    return lastModifiedDate && lastModifiedDate.getTime() > latestDate.getTime() ? lastModifiedDate : followingDate;
}

function getManagedProperties(document: SolidDocument, resourceUrl: string, models: ModelConstructor[]): Set<string> {
    const types = new Set(document.statements(resourceUrl, RDF_TYPE_PREDICATE).map((quad) => quad.object.value));
    const managedProperties = new Set<string>();

    for (const model of models) {
        if (!model.matchesRDFClasses(types)) {
            continue;
        }

        for (const properties of Object.values(getSchema(model).rdfFieldProperties)) {
            for (const property of properties) {
                managedProperties.add(normalizeRDFIRI(property.value));
            }
        }
    }

    return managedProperties;
}

function getPropertyStates(
    document: SolidDocument,
    resourceUrl: string,
    operations: Operation[],
    managedProperties: Set<string>,
): PropertyState[] {
    const isContainer = document.url.endsWith('/');
    const states = new Map<string, PropertyState>();
    const getState = (property: string) => {
        const key = normalizeRDFIRI(property);
        const state = states.get(key) ?? { property, operations: [], values: [] };

        states.set(key, state);

        return state;
    };

    for (const operation of operations) {
        if (!isPropertyOperation(operation) || !isTrackedHistoryPredicate(operation.predicate, { isContainer })) {
            continue;
        }

        getState(operation.property).operations.push(operation);
    }

    for (const quad of document.statements(resourceUrl)) {
        if (!isTrackedHistoryPredicate(quad.predicate, { isContainer })) {
            continue;
        }

        const key = normalizeRDFIRI(quad.predicate.value);

        if (!managedProperties.has(key) && !states.has(key)) {
            continue;
        }

        const state = getState(quad.predicate.value);

        state.property = quad.predicate.value;
        state.values.push(quad.object);
    }

    return Array.from(states.values());
}

function hasBlankNodes(values: Quad_Object[]): boolean {
    return values.some((value) => value.termType === 'BlankNode');
}

function isUntrackedChange(state: PropertyState): boolean {
    const resolvedValues = foldPropertyOperations(state.operations);

    return !hasBlankNodes(resolvedValues) && !hasBlankNodes(state.values) && !valuesEqual(resolvedValues, state.values);
}

function createBackfillOperation(resourceUrl: string, state: PropertyState, date: Date): PropertyOperation {
    const attributes = { resourceUrl, property: state.property, date };
    const operation =
        state.values.length === 0
            ? new (requireBootedModel('UnsetPropertyOperation'))(attributes)
            : new (requireBootedModel('SetPropertyOperation'))({
                  ...attributes,
                  value: state.values.map((value) => value.value),
              }).setValues(state.values);

    operation.mintUrl();

    return operation;
}

function getCreatedAt(document: SolidDocument, metadataSubject: Quad_Subject): Date | null {
    const createdAt = document.statement(metadataSubject, CRDT_CREATED_AT_PREDICATE)?.object.value;

    return createdAt ? parseDate(createdAt) : null;
}

function getResourceBackfillOperations(
    document: SolidDocument,
    resourceUrl: string,
    operations: Operation[],
    models: ModelConstructor[],
): PropertyOperation[] {
    if (operations.length === 0) {
        return [];
    }

    const metadataSubject = findMetadataSubject(document.getQuads(), resourceUrl);

    if (!metadataSubject) {
        return [];
    }

    const managedProperties = getManagedProperties(document, resourceUrl, models);
    const createdAt = getCreatedAt(document, metadataSubject);
    const backfillDate = getBackfillDate(document, operations);

    return getPropertyStates(document, resourceUrl, operations, managedProperties)
        .filter(isUntrackedChange)
        .map((state) =>
            createBackfillOperation(
                resourceUrl,
                state,
                state.operations.length === 0 ? (createdAt ?? backfillDate) : backfillDate,
            ),
        );
}

export async function getDocumentOperations(document: SolidDocument): Promise<ModelWithUrl<Operation>[]> {
    const operations = await Promise.all(
        getCoreOperationModels().map((operationModel) => operationModel.fromDocument(document).all()),
    );

    return operations.flat() as ModelWithUrl<Operation>[];
}

export function getBackfillOperations(
    document: SolidDocument,
    operations: Operation[],
    resourceUrls: string[],
    models: ModelConstructor[],
): PropertyOperation[] {
    const tombstonedResourceUrls = getTombstonedResourceUrls(document);

    return resourceUrls
        .filter((resourceUrl) => !tombstonedResourceUrls.has(resourceUrl))
        .flatMap((resourceUrl) =>
            getResourceBackfillOperations(
                document,
                resourceUrl,
                operations.filter((operation) => operation.resourceUrl === resourceUrl),
                models,
            ),
        );
}

export async function getBackfillDocumentUpdates(
    document: SolidDocument,
    resourceUrls: string[],
    models: ModelConstructor[],
): Promise<EngineOperation[]> {
    const hasOperations = resourceUrls.some((url) => getResourceOperationUrls(document, url).length > 0);

    if (!hasOperations) {
        return [];
    }

    const operations = await getDocumentOperations(document);
    const backfillOperations = getBackfillOperations(document, operations, resourceUrls, models);

    if (backfillOperations.length === 0) {
        return [];
    }

    return getNewOperationsDocumentUpdates(document, operations, backfillOperations);
}
