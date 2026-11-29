import type Engine from 'soukai-bis/engines/Engine';
import {
    isCreatedLocalChange,
    isDeletedLocalChange,
    mergeLocalChanges,
    withoutResourceLocalChanges,
} from 'soukai-bis/engines/local-changes';
import type LocalEngine from 'soukai-bis/engines/LocalEngine';
import type { DocumentLocalChanges, LocalChangesUpdate } from 'soukai-bis/engines/LocalEngine';
import { isLocalEngine } from 'soukai-bis/engines/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { tracksLocalChanges } from 'soukai-bis/models/local-changes';
import type Model from 'soukai-bis/models/Model';
import type { ModelWithUrl } from 'soukai-bis/models/types';

export function recordsLocalChanges(model: Model, engine: LocalEngine | null): boolean {
    return !!engine && tracksLocalChanges(model.static());
}

export function isCreatedLocally(model: ModelWithUrl, changes: DocumentLocalChanges | null): boolean {
    return isCreatedLocalChange(changes?.resources[model.url]);
}

export function isDeletedLocally(model: Model, changes: DocumentLocalChanges | null): boolean {
    return !!model.url && isDeletedLocalChange(changes?.resources[model.url]);
}

export function assertRestorableModels(models: Model[]): void {
    for (const model of models) {
        if (model.tracksChanges()) {
            continue;
        }

        throw new SoukaiError(
            `Can't create ${model.static('modelName')} model (${model.url}), it was deleted locally and synced ` +
                'models without history are immutable (they can only be created and deleted).',
        );
    }
}

export function assertMutableModels(models: Model[], engine: Engine | undefined): void {
    const localEngine = engine && isLocalEngine(engine) ? engine : null;

    for (const model of models) {
        if (!model.exists() || model.isMarkedForDeletion()) {
            continue;
        }

        if (model.isImmutable()) {
            throw new SoukaiError(
                `Can't update ${model.static('modelName')} model (${model.url}), immutable models can only be created and deleted.`,
            );
        }

        if (!recordsLocalChanges(model, localEngine) || model.tracksChanges() || model.requireUrl().endsWith('/')) {
            continue;
        }

        throw new SoukaiError(
            `Can't update ${model.static('modelName')} model (${model.url}), synced models without history are ` +
                'immutable (they can only be created and deleted).',
        );
    }
}

export function createdModelsLocalChanges(models: Model[], date: Date): LocalChangesUpdate | undefined {
    const createdUrls = models
        .filter((model) => tracksLocalChanges(model.static()) && !model.isMarkedForDeletion() && model.url)
        .map((model) => model.requireUrl());

    if (createdUrls.length === 0) {
        return undefined;
    }

    return (changes) =>
        mergeLocalChanges(changes, {
            resources: Object.fromEntries(createdUrls.map((url) => [url, { createdAt: date }])),
        });
}

export function updatedModelsLocalChanges({
    date,
    updatedModels,
    removedModels,
    restoredModels,
    newOperations,
    deletedOperations,
}: {
    date: Date;
    updatedModels: Model[];
    removedModels: ModelWithUrl[];
    restoredModels: Model[];
    newOperations: Map<string, string[]>;
    deletedOperations: Map<string, string[]>;
}): LocalChangesUpdate | undefined {
    const additions: DocumentLocalChanges = { resources: {} };
    const removedUrls = removedModels.filter((model) => tracksLocalChanges(model.static())).map((model) => model.url);
    const restoredUrls = restoredModels.map((model) => model.requireUrl());

    for (const model of updatedModels) {
        if (!tracksLocalChanges(model.static()) || !model.url) {
            continue;
        }

        if (restoredModels.includes(model)) {
            const operations = newOperations.get(model.url) ?? [];

            if (operations.length > 0) {
                additions.resources[model.url] = { newOperations: operations };
            }

            continue;
        }

        if (!model.exists()) {
            additions.resources[model.url] = { createdAt: date };

            continue;
        }

        if (model.tracksChanges()) {
            const operations = newOperations.get(model.url) ?? [];

            if (operations.length > 0) {
                additions.resources[model.url] = { newOperations: operations };
            }

            continue;
        }

        if (model.url.endsWith('/')) {
            additions.resources[model.url] = { updatedAt: date };
        }
    }

    for (const [url, operations] of deletedOperations) {
        additions.resources[url] =
            operations.length > 0 ? { deletedAt: date, deletedOperations: operations } : { deletedAt: date };
    }

    if (Object.keys(additions.resources).length === 0 && removedUrls.length === 0 && restoredUrls.length === 0) {
        return undefined;
    }

    return (changes) => {
        const merged = mergeLocalChanges(
            changes && withoutResourceLocalChanges(changes, new Set(restoredUrls)),
            additions,
        );

        for (const url of removedUrls) {
            delete merged.resources[url];
        }

        return merged;
    };
}
