import type { Quad } from '@rdfjs/types';
import { buildRDFTypeMap } from 'soukai-bis/models/concerns/rdf';
import { getSchema, remoteModels } from 'soukai-bis/models/internals/model';
import { getBootedModels } from 'soukai-bis/models/registry';
import { remote } from 'soukai-bis/models/remote';
import type { Schema } from 'soukai-bis/models/schema';
import type { ModelConstructor } from 'soukai-bis/models/types';
import { isModelClass, isModelClassOrSubclass } from 'soukai-bis/models/utils';

function isRemoteVariant(modelClass: ModelConstructor): boolean {
    return remoteModels.get(Object.getPrototypeOf(modelClass)) === modelClass;
}

function declaresOwnRDFClasses(modelClass: ModelConstructor): boolean {
    const schema = getSchema(modelClass);
    let parentClass = Object.getPrototypeOf(modelClass);

    while (isModelClass(parentClass) && getSchema(parentClass) === schema) {
        parentClass = Object.getPrototypeOf(parentClass);
    }

    if (!isModelClass(parentClass)) {
        return true;
    }

    const parentRDFClasses = new Set(parentClass.getRDFClasses());
    const rdfClasses = modelClass.getRDFClasses();

    return (
        rdfClasses.length !== parentRDFClasses.size || rdfClasses.some((rdfClass) => !parentRDFClasses.has(rdfClass))
    );
}

function getInheritanceDepth(modelClass: ModelConstructor, baseClass: ModelConstructor): number {
    let depth = 0;
    let prototype = modelClass;

    while (prototype !== baseClass) {
        prototype = Object.getPrototypeOf(prototype);
        depth++;
    }

    return depth;
}

function compareSpecificity(baseClass: ModelConstructor) {
    return (a: ModelConstructor, b: ModelConstructor): number =>
        getInheritanceDepth(b, baseClass) - getInheritanceDepth(a, baseClass) ||
        b.getRDFClasses().length - a.getRDFClasses().length;
}

export function resolvePolymorphicClass<T extends ModelConstructor>(relatedClass: T, quads: Quad[], url: string): T {
    const typeMap = buildRDFTypeMap(quads);
    const hasRDFClass = (rdfClass: string) => !!typeMap.get(rdfClass)?.has(url);
    const baseClass: ModelConstructor = isRemoteVariant(relatedClass)
        ? Object.getPrototypeOf(relatedClass)
        : relatedClass;

    if (!baseClass.matchesRDFClasses(hasRDFClass)) {
        return relatedClass;
    }

    const baseSchema = getSchema(baseClass);
    const candidates = new Map<Schema, ModelConstructor>();

    for (const bootedModel of getBootedModels().values()) {
        const schema = getSchema(bootedModel);
        const candidate = candidates.get(schema);

        if (
            schema === baseSchema ||
            !isModelClassOrSubclass(bootedModel, baseClass) ||
            !declaresOwnRDFClasses(bootedModel) ||
            !bootedModel.matchesRDFClasses(hasRDFClass) ||
            (candidate && getInheritanceDepth(candidate, baseClass) <= getInheritanceDepth(bootedModel, baseClass))
        ) {
            continue;
        }

        candidates.set(schema, bootedModel);
    }

    const compare = compareSpecificity(baseClass);
    const [resolvedClass] = Array.from(candidates.values()).sort(compare);

    if (!resolvedClass) {
        return relatedClass;
    }

    return (relatedClass.remote ? remote(resolvedClass) : resolvedClass) as T;
}
