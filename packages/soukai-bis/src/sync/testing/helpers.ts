import type { CompleteSolidUserProfile } from '@noeldemartin/solid-utils';
import type { ListenersManager } from '@noeldemartin/utils';
import { addSyncFailure } from 'soukai-bis/jobs/sync/concerns/failures';
import type { ExternalSource } from 'soukai-bis/jobs/sync/external-sources';
import SyncJob from 'soukai-bis/jobs/sync/SyncJob';
import type {
    DocumentFailedEvent,
    ExternalDocumentFailedEvent,
    ExternalFileFailedEvent,
    FileFailedEvent,
    FilePushedEvent,
    SyncJobListener,
    SyncJobResult,
} from 'soukai-bis/jobs/sync/SyncJob';
import TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import TypeRegistration from 'soukai-bis/models/interop/TypeRegistration';
import type { ModelConstructor, ModelWithUrl } from 'soukai-bis/models/types';
import { newModelContainerUrls } from 'soukai-bis/sync/concerns/container-urls';
import Sync from 'soukai-bis/sync/Sync';
import type { SyncBootConfig, SyncSetupState } from 'soukai-bis/sync/Sync';
import type SyncSession from 'soukai-bis/sync/SyncSession';
import type {
    ModelContainerUrls,
    SyncProperties,
    SyncSessionConfig,
    SyncTypeIndexes,
} from 'soukai-bis/sync/SyncSession';
import FakeSyncStorageProvider from 'soukai-bis/sync/testing/FakeSyncStorageProvider';
import FakeUserProfileManager from 'soukai-bis/sync/testing/FakeUserProfileManager';
import Post from 'soukai-bis/testing/stubs/Post';
import { vi } from 'vite-plus/test';

export let session: SyncSession;
export let storage: FakeSyncStorageProvider;
export let properties: Partial<SyncProperties> = {};

export const user: CompleteSolidUserProfile = {
    webId: 'https://alice.example/profile/card#me',
    shallow: false,
    cloakedDocumentUrls: [],
    publicTypeIndexUrls: [],
    privateTypeIndexUrls: [],
    storageUrls: ['https://alice.example/'],
    writableProfileUrl: 'https://alice.example/profile/card',
};

export function typeIndexWithRegistrations(registrations: [ModelConstructor, string][] = []): ModelWithUrl<TypeIndex> {
    const typeIndex = new TypeIndex({ url: 'https://alice.example/settings/privateTypeIndex' }, { exists: true });

    typeIndex.relatedRegistrations.related = registrations.map(
        ([modelClass, instanceContainer]) =>
            new TypeRegistration({
                forClass: modelClass.getRDFClasses(),
                instanceContainer,
            }),
    );

    return typeIndex as ModelWithUrl<TypeIndex>;
}

export function postContainerUrls(containerUrls: Partial<ModelContainerUrls> = {}): ModelContainerUrls {
    return { ...newModelContainerUrls('https://alice.example/posts/'), ...containerUrls };
}

export function typeIndexes(registrations: [ModelConstructor, string][] = []): () => Promise<SyncTypeIndexes> {
    return async () => ({ publicTypeIndexes: [], privateTypeIndexes: [typeIndexWithRegistrations(registrations)] });
}

export async function connect(
    config: Partial<SyncSessionConfig> &
        Partial<SyncBootConfig> & {
            findTypeIndexes?: () => Promise<SyncTypeIndexes>;
            containerUrls?: Record<string, ModelContainerUrls>;
            externalSources?: ExternalSource[];
            setupState?: SyncSetupState | null;
        } = {},
): Promise<SyncSession> {
    const {
        findTypeIndexes,
        containerUrls,
        externalSources,
        setupState,
        storageProvider,
        models,
        user: sessionUser,
        profileManager,
        ...sessionConfig
    } = config;

    properties = {};
    storage = new FakeSyncStorageProvider({ containerUrls, externalSources, setupState });

    await Sync.boot({ storageProvider: storageProvider ?? storage, models });

    return (session = await Sync.connect({
        ...(sessionUser
            ? { user: sessionUser }
            : { profileManager: profileManager ?? new FakeUserProfileManager(findTypeIndexes) }),
        online: true,
        autoPush: false,
        ...sessionConfig,
        onUpdated: (changes) => {
            properties = { ...properties, ...changes };

            return sessionConfig.onUpdated?.(changes);
        },
    }));
}

export function fakeSyncJob(
    options: {
        createdTypeIndex?: TypeIndex;
        failedRegistrations?: ModelConstructor[];
        failedDocuments?: DocumentFailedEvent[];
        failedFiles?: FileFailedEvent[];
        failedExternalDocuments?: ExternalDocumentFailedEvent[];
        failedExternalFiles?: ExternalFileFailedEvent[];
        onRun?: (job: SyncJob) => unknown;
        pushedFiles?: FilePushedEvent[];
        syncedFileUrls?: string[];
        updatedProfile?: CompleteSolidUserProfile;
    } = {},
): void {
    vi.spyOn(SyncJob.prototype as unknown as { run(): Promise<SyncJobResult> }, 'run').mockImplementation(
        async function (this: SyncJob) {
            const { _listeners: listeners } = this as unknown as { _listeners: ListenersManager<SyncJobListener> };

            await options.onRun?.(this);

            if (options.updatedProfile) {
                await listeners.emit('onProfileUpdated', options.updatedProfile);
            }

            if (options.createdTypeIndex) {
                await listeners.emit('onModelsRegistered', {
                    typeIndex: options.createdTypeIndex,
                    models: [Post],
                    mode: 'container',
                });
            }

            if (options.failedRegistrations) {
                await listeners.emit('onModelsRegistrationFailed', {
                    models: options.failedRegistrations,
                    error: new Error('Registration failed'),
                    mode: 'container',
                });
            }

            for (const event of options.failedDocuments ?? []) {
                addSyncFailure(this.failedDocuments, event.url, event.error);

                await listeners.emit('onDocumentFailed', event);
            }

            for (const event of options.failedFiles ?? []) {
                addSyncFailure(this.failedFiles, event.url, event.error);

                await listeners.emit('onFileFailed', event);
            }

            for (const event of options.failedExternalDocuments ?? []) {
                addSyncFailure(this.failedExternalDocuments, event.url, event.error);

                await listeners.emit('onExternalDocumentFailed', event);
            }

            for (const event of options.failedExternalFiles ?? []) {
                addSyncFailure(this.failedExternalFiles, event.url, event.error);

                await listeners.emit('onExternalFileFailed', event);
            }

            for (const pushedFile of options.pushedFiles ?? []) {
                this.syncedFileUrls.add(pushedFile.url);

                await listeners.emit('onFilePushed', pushedFile);
            }

            for (const url of options.syncedFileUrls ?? []) {
                this.syncedFileUrls.add(url);
            }

            return {
                syncedDocumentUrls: new Set(),
                syncedFileUrls: new Set(),
                failedDocuments: this.failedDocuments,
                failedFiles: this.failedFiles,
                failedExternalDocuments: this.failedExternalDocuments,
                failedExternalFiles: this.failedExternalFiles,
            };
        },
    );
}
