import type { SolidDocument } from '@noeldemartin/solid-utils';
import type { Quad_Object } from '@rdfjs/types';
import type EngineOperation from 'soukai-bis/engines/operations/EngineOperation';
import { RDF_TYPE_PREDICATE } from 'soukai-bis/lib/internals/rdf';
import { normalizeRDFIRI } from 'soukai-bis/lib/internals/rdf-prefix-aliases';
import { getResourceOperationUrls } from 'soukai-bis/models/concerns/crdts';
import { getCoreOperationModels } from 'soukai-bis/models/crdts/core-lazy';
import { foldPropertyOperations, isPropertyOperation, valuesEqual } from 'soukai-bis/models/crdts/helpers';
import type Operation from 'soukai-bis/models/crdts/Operation';
import type PropertyOperation from 'soukai-bis/models/crdts/PropertyOperation';
import { findMetadataSubject } from 'soukai-bis/models/crdts/soft-deletes';
import { requireBootedModel } from 'soukai-bis/models/registry';
import type { ModelWithUrl } from 'soukai-bis/models/types';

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

function getPropertyStates(document: SolidDocument, resourceUrl: string, operations: Operation[]): PropertyState[] {
    const states = new Map<string, PropertyState>();
    const getState = (property: string) => {
        const key = normalizeRDFIRI(property);
        const state = states.get(key) ?? { property, operations: [], values: [] };

        states.set(key, state);

        return state;
    };

    for (const operation of operations) {
        if (!isPropertyOperation(operation) || operation.hasPredicate(RDF_TYPE_PREDICATE)) {
            continue;
        }

        getState(operation.property).operations.push(operation);
    }

    for (const quad of document.statements(resourceUrl)) {
        if (quad.predicate.equals(RDF_TYPE_PREDICATE)) {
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

function getResourceBackfillOperations(
    document: SolidDocument,
    resourceUrl: string,
    operations: Operation[],
): PropertyOperation[] {
    const hasPropertyOperations = operations.some(isPropertyOperation);

    if (!hasPropertyOperations || !findMetadataSubject(document.getQuads(), resourceUrl)) {
        return [];
    }

    const date = getBackfillDate(document, operations);

    return getPropertyStates(document, resourceUrl, operations)
        .filter(isUntrackedChange)
        .map((state) => createBackfillOperation(resourceUrl, state, date));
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
): PropertyOperation[] {
    const tombstonedResourceUrls = getTombstonedResourceUrls(document);

    return resourceUrls
        .filter((resourceUrl) => !tombstonedResourceUrls.has(resourceUrl))
        .flatMap((resourceUrl) =>
            getResourceBackfillOperations(
                document,
                resourceUrl,
                operations.filter((operation) => operation.resourceUrl === resourceUrl),
            ),
        );
}

export async function getBackfillDocumentUpdates(
    document: SolidDocument,
    resourceUrls: string[],
): Promise<EngineOperation[]> {
    const hasOperations = resourceUrls.some((url) => getResourceOperationUrls(document, url).length > 0);

    if (!hasOperations) {
        return [];
    }

    const operations = await getDocumentOperations(document);
    const backfillOperations = getBackfillOperations(document, operations, resourceUrls);

    if (backfillOperations.length === 0) {
        return [];
    }

    return getNewOperationsDocumentUpdates(document, operations, backfillOperations);
}
