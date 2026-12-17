import { isArray } from '@noeldemartin/utils';
import { FilesSyncStrategies } from 'soukai-bis/jobs/sync/concerns/files';
import type { FilesSyncStrategy, SyncFilesConfig } from 'soukai-bis/jobs/sync/concerns/files';
import type { SyncApplicationModel } from 'soukai-bis/jobs/sync/SyncJob';
import { isCoreModel } from 'soukai-bis/models/core';
import { getBootedModels } from 'soukai-bis/models/registry';
import type { ModelConstructor } from 'soukai-bis/models/types';

function normalizeSyncFiles(files: SyncFilesDeclaration | undefined): SyncFilesConfig[] {
    if (!files) {
        return [];
    }

    if (files === true) {
        return [{ strategy: FilesSyncStrategies.Container }];
    }

    if (typeof files === 'string') {
        return [{ strategy: files }];
    }

    return (isArray(files) ? files : [files]).map((config) => ({
        ...config,
        strategy: config.strategy ?? (config.fields ? FilesSyncStrategies.Document : FilesSyncStrategies.Container),
    }));
}

export interface SyncFilesDeclarationConfig extends Omit<SyncFilesConfig, 'strategy'> {
    strategy?: FilesSyncStrategy;
}

export type SyncFilesDeclaration =
    | boolean
    | FilesSyncStrategy
    | SyncFilesDeclarationConfig
    | SyncFilesDeclarationConfig[];

export interface SyncModelDeclarationOptions {
    path?: string;
    public?: boolean;
    singleton?: boolean;
    files?: SyncFilesDeclaration;
}

export type SyncModelDeclaration = boolean | SyncModelDeclarationOptions;

export function defineSync(options: SyncModelDeclarationOptions): SyncModelDeclarationOptions {
    return options;
}

export function getSyncDeclaration(modelClass: ModelConstructor): SyncModelDeclaration | undefined {
    return Object.hasOwn(modelClass, 'sync') ? modelClass.sync : undefined;
}

export function getSyncApplicationModels(
    models: Map<string, ModelConstructor> | Iterable<ModelConstructor> = getBootedModels(),
): SyncApplicationModel[] {
    const modelClasses = models instanceof Map ? models.values() : models;
    const applicationModels: SyncApplicationModel[] = [];

    for (const modelClass of modelClasses) {
        if (isCoreModel(modelClass) || modelClass.remote) {
            continue;
        }

        const declaration = getSyncDeclaration(modelClass);

        if (declaration === false) {
            continue;
        }

        const options = typeof declaration === 'object' ? declaration : {};
        const files = normalizeSyncFiles(options.files);

        applicationModels.push({
            model: modelClass,
            files: files.length > 0 ? files : undefined,
            registration: declaration
                ? {
                      path: options.path,
                      public: options.public,
                      mode: options.singleton ? 'instance' : 'container',
                  }
                : false,
        });
    }

    return applicationModels;
}
