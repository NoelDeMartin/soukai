import type { SolidDocument } from '@noeldemartin/solid-utils';
import { weakMemo } from '@noeldemartin/utils';
import type { Term } from '@rdfjs/types';
import { RDF_TYPE_PREDICATE } from 'soukai-bis/lib/internals/rdf';
import { getRDFIRIVariants } from 'soukai-bis/lib/internals/rdf-prefix-aliases';
import { isCoreModel } from 'soukai-bis/models/core';
import { getFieldRDFProperties, getSchema } from 'soukai-bis/models/internals/model';
import { getBootedModels } from 'soukai-bis/models/registry';
import BelongsToManyRelation from 'soukai-bis/models/relations/BelongsToManyRelation';
import BelongsToOneRelation from 'soukai-bis/models/relations/BelongsToOneRelation';
import DocumentContainsManyRelation from 'soukai-bis/models/relations/DocumentContainsManyRelation';
import HasManyRelation from 'soukai-bis/models/relations/HasManyRelation';
import HasOneRelation from 'soukai-bis/models/relations/HasOneRelation';
import type { ModelConstructor } from 'soukai-bis/models/types';

type SameDocumentRelation =
    | { type: 'contains'; relatedModelName: string }
    | {
          type: 'links';
          direction: 'out' | 'in';
          foreignKey: string;
          relatedModelName: string;
      };

function getTermId(term: Term): string {
    return term.termType === 'BlankNode' ? `_:${term.value}` : term.value;
}

function getSameDocumentRelations(modelClass: ModelConstructor): SameDocumentRelation[] {
    const schema = getSchema(modelClass);

    return weakMemo('same-document-relations', schema, () => {
        const relations: SameDocumentRelation[] = [];

        for (const relation of Object.values(schema.relations)) {
            if (!relation.options.usingSameDocument || (relation.options.localKey ?? 'url') !== 'url') {
                continue;
            }

            if (relation.relationClass === DocumentContainsManyRelation) {
                relations.push({ type: 'contains', relatedModelName: relation.relatedModelName });

                continue;
            }

            const foreignKey = relation.options.foreignKey;
            const isBelongsTo =
                relation.relationClass === BelongsToOneRelation || relation.relationClass === BelongsToManyRelation;
            const isHas = relation.relationClass === HasOneRelation || relation.relationClass === HasManyRelation;

            if (!foreignKey || (!isBelongsTo && !isHas)) {
                continue;
            }

            relations.push({
                type: 'links',
                direction: isBelongsTo ? 'out' : 'in',
                foreignKey,
                relatedModelName: relation.relatedModelName,
            });
        }

        return relations;
    });
}

function getDocumentResources(document: SolidDocument): Map<string, Set<string>> {
    const resources = new Map<string, Set<string>>();

    for (const quad of document.statements(undefined, RDF_TYPE_PREDICATE)) {
        const resourceId = getTermId(quad.subject);
        const rdfClasses = resources.get(resourceId) ?? new Set<string>();

        rdfClasses.add(quad.object.value);
        resources.set(resourceId, rdfClasses);
    }

    return resources;
}

function indexDocumentLinks(document: SolidDocument, resources: Map<string, Set<string>>): Map<string, string[]> {
    const links = new Map<string, string[]>();
    const add = (key: string, value: string) => {
        const values = links.get(key);

        if (values) {
            values.push(value);
        } else {
            links.set(key, [value]);
        }
    };

    for (const quad of document.getQuads()) {
        if (quad.object.termType !== 'NamedNode' && quad.object.termType !== 'BlankNode') {
            continue;
        }

        const subjectId = getTermId(quad.subject);
        const objectId = getTermId(quad.object);

        if (!resources.has(subjectId) || !resources.has(objectId)) {
            continue;
        }

        add(`out\0${subjectId}\0${quad.predicate.value}`, objectId);
        add(`in\0${objectId}\0${quad.predicate.value}`, subjectId);
    }

    return links;
}

function getRelationChildIds(
    parentId: string,
    modelClass: ModelConstructor,
    relation: SameDocumentRelation,
    relatedClass: ModelConstructor,
    resources: Map<string, Set<string>>,
    links: Map<string, string[]>,
): string[] {
    if (relation.type === 'contains') {
        return Array.from(resources.entries())
            .filter(([id, classes]) => id !== parentId && relatedClass.matchesRDFClasses(classes))
            .map(([id]) => id);
    }

    const ownerClass = relation.direction === 'out' ? modelClass : relatedClass;
    const predicates = getFieldRDFProperties(ownerClass, relation.foreignKey).flatMap((property) =>
        getRDFIRIVariants(property.value),
    );

    return predicates
        .flatMap((predicate) => links.get(`${relation.direction}\0${parentId}\0${predicate}`) ?? [])
        .filter((childId) => childId !== parentId && relatedClass.matchesRDFClasses(resources.get(childId) ?? []));
}

function getChildrenByParent(
    document: SolidDocument,
    resources: Map<string, Set<string>>,
    models: ModelConstructor[],
): Map<string, Set<string>> {
    const childrenByParent = new Map<string, Set<string>>();
    const visitedModels = new Map<string, Set<ModelConstructor>>();
    const pending: [string, ModelConstructor][] = [];
    const visit = (resourceId: string, modelClass: ModelConstructor) => {
        const resourceModels = visitedModels.get(resourceId) ?? new Set<ModelConstructor>();

        if (resourceModels.has(modelClass)) {
            return;
        }

        resourceModels.add(modelClass);
        visitedModels.set(resourceId, resourceModels);
        pending.push([resourceId, modelClass]);
    };

    for (const [resourceId, rdfClasses] of resources) {
        models.filter((model) => model.matchesRDFClasses(rdfClasses)).forEach((model) => visit(resourceId, model));
    }

    if (visitedModels.size <= 1) {
        return childrenByParent;
    }

    const links = indexDocumentLinks(document, resources);
    const bootedModels = getBootedModels();

    for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
        const [parentId, modelClass] = entry;

        for (const relation of getSameDocumentRelations(modelClass)) {
            const relatedClass = bootedModels.get(relation.relatedModelName);

            if (!relatedClass || isCoreModel(relatedClass)) {
                continue;
            }

            for (const childId of getRelationChildIds(parentId, modelClass, relation, relatedClass, resources, links)) {
                const children = childrenByParent.get(parentId) ?? new Set<string>();

                children.add(childId);
                childrenByParent.set(parentId, children);
                visit(childId, relatedClass);
            }
        }
    }

    return childrenByParent;
}

function getDescendants(resourceId: string, childrenByParent: Map<string, Set<string>>): Set<string> {
    const descendants = new Set<string>();
    const pending = [resourceId];

    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
        for (const childId of childrenByParent.get(current) ?? []) {
            if (descendants.has(childId)) {
                continue;
            }

            descendants.add(childId);
            pending.push(childId);
        }
    }

    return descendants;
}

function getEmbeddedResources(childrenByParent: Map<string, Set<string>>): Set<string> {
    const embedded = new Set<string>();

    for (const [parentId, children] of childrenByParent) {
        for (const childId of children) {
            if (embedded.has(childId)) {
                continue;
            }

            const descendants = getDescendants(childId, childrenByParent);
            const isCycle = descendants.has(parentId);

            if (isCycle) {
                continue;
            }

            embedded.add(childId);
            descendants.forEach((descendantId) => embedded.add(descendantId));
        }
    }

    return embedded;
}

export function getDocumentPrimaryResources(
    document: SolidDocument,
    models: ModelConstructor[],
): Map<string, Set<string>> {
    const resources = getDocumentResources(document);

    if (resources.size <= 1) {
        return resources;
    }

    const nonCoreModels = models.filter((model) => !isCoreModel(model));
    const childrenByParent = getChildrenByParent(document, resources, nonCoreModels);

    getEmbeddedResources(childrenByParent).forEach((resourceId) => resources.delete(resourceId));

    return resources;
}
