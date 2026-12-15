import { arrayFilter, escapeRegexText, silenced, urlRoute } from '@noeldemartin/utils';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import DocumentNotFoundError from 'soukai-bis/errors/DocumentNotFoundError';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import type { ModelConstructor } from 'soukai-bis/models';
import { getBootedModels } from 'soukai-bis/models/registry';

type SyncSourceLocation =
    | { containerUrl: string; instanceUrl?: undefined }
    | { instanceUrl: string; containerUrl?: undefined };

export type SyncSource = SyncSourceLocation & { models: ModelConstructor[] };
export type SerializedSyncSource = SyncSourceLocation & { modelNames: string[] };

export function getSyncSourceUrl(source: SyncSource): string {
    return source.containerUrl !== undefined ? source.containerUrl : urlRoute(source.instanceUrl);
}

export function isInSyncSource(source: SyncSource, url: string): boolean {
    return source.containerUrl !== undefined
        ? url.startsWith(source.containerUrl)
        : urlRoute(url) === urlRoute(source.instanceUrl);
}

export function serializeSyncSource({ models, ...location }: SyncSource): SerializedSyncSource {
    return { ...location, modelNames: models.map((model) => model.modelName) };
}

export function restoreSyncSource({ modelNames, ...location }: SerializedSyncSource): SyncSource {
    const bootedModels = getBootedModels();
    const models = arrayFilter(modelNames.map((modelName) => bootedModels.get(modelName)));
    const syncSource: SyncSource = { ...location, models };

    if (models.length !== modelNames.length) {
        throw new SoukaiError(
            `Can't restore source ${getSyncSourceUrl(syncSource)}, some of its models aren't ` +
                `booted (${modelNames.join(', ')})`,
        );
    }

    return syncSource;
}

export function assertSyncSourceModelsBooted(source: SyncSource): void {
    const bootedModels = getBootedModels();

    for (const model of source.models) {
        if (bootedModels.get(model.modelName) !== model) {
            throw new SoukaiError(
                `Can't add source ${getSyncSourceUrl(source)}, the '${model.modelName}' model class isn't booted`,
            );
        }
    }
}

export async function deleteSyncSourceData(source: SyncSource): Promise<string[]> {
    const localEngine = requireLocalEngine();

    if (source.containerUrl !== undefined) {
        const pattern = new RegExp(`^${escapeRegexText(source.containerUrl)}`);
        const deletedUrls = Object.keys(await localEngine.getDocumentsLastModifiedAt()).filter((url) =>
            pattern.test(url),
        );

        await localEngine.dropContainers(pattern);

        return deletedUrls;
    }

    const documentUrl = getSyncSourceUrl(source);
    const deleted = await silenced(localEngine.deleteDocument(documentUrl), { ignore: DocumentNotFoundError });

    return deleted ? [documentUrl] : [];
}
