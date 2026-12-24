import { throttle } from '@noeldemartin/utils';
import { getEngine } from 'soukai-bis/engines/state';
import { isLocalEngine } from 'soukai-bis/engines/utils';
import type { SerializedModel } from 'soukai-bis/models/concerns/serialization';
import TypeIndex from 'soukai-bis/models/interop/TypeIndex';

import {
    restoreSyncJobConfig,
    serializeError,
    serializeSyncConflict,
    serializeSyncJobEvent,
    serializeSyncJobResult,
} from './serialization';
import type {
    SerializedError,
    SerializedSyncConflict,
    SerializedSyncJobConfig,
    SerializedSyncJobEvent,
} from './serialization';
import SyncJob from './SyncJob';
import type { SyncConflictResolution, SyncJobConfig, SyncJobListener } from './SyncJob';

export type SyncJobRunnerEvent = Exclude<
    keyof SyncJobListener,
    'onUpdated' | 'onFinished' | 'onCancelled' | 'onFailed'
>;

export interface SyncJobRunnerResult {
    cancelled: boolean;
    syncedDocumentUrls: string[];
    syncedFileUrls: string[];
    error?: unknown;
}

export interface SerializedSyncJobResult extends SyncJobRunnerResult {
    error?: SerializedError;
}

export interface SyncJobRunnerContext {
    config: Omit<SyncJobConfig, 'runner'>;
    signal: AbortSignal;

    emit<TEvent extends SyncJobRunnerEvent>(
        event: TEvent,
        ...payload: Parameters<Required<SyncJobListener>[TEvent]>
    ): Promise<void>;
    updateProgress(progress: number): Promise<void>;
    refreshLocalChanges(): Promise<void>;
}

export interface SyncJobRunner {
    run(context: SyncJobRunnerContext): Promise<SyncJobRunnerResult>;
}

export interface SerializedSyncJobCallbacks {
    createPublicTypeIndex?: () => Promise<SerializedModel>;
    createPrivateTypeIndex?: () => Promise<SerializedModel>;
    resolveConflict?: (conflict: SerializedSyncConflict) => Promise<SyncConflictResolution>;
}

export interface RunSerializedSyncJobOptions {
    config: SerializedSyncJobConfig;
    callbacks?: SerializedSyncJobCallbacks;
    signal?: AbortSignal;
    onEvent?: (event: SerializedSyncJobEvent) => unknown;
    onProgress?: (progress: number) => unknown;
    refreshLocalChanges?: () => unknown;
}

function createEventForwardingListener(
    onEvent: (event: SerializedSyncJobEvent) => unknown,
): Required<Pick<SyncJobListener, SyncJobRunnerEvent>> {
    const emit = (event: SyncJobRunnerEvent, ...args: unknown[]) =>
        onEvent(serializeSyncJobEvent(event, ...(args as [never])));

    return {
        onModelsRegistered: (event) => emit('onModelsRegistered', event),
        onModelsRegistrationFailed: (event) => emit('onModelsRegistrationFailed', event),
        onDocumentUpdated: (url) => emit('onDocumentUpdated', url),
        onDocumentDeleted: (url) => emit('onDocumentDeleted', url),
        onDocumentFailed: (event) => emit('onDocumentFailed', event),
        onFileFailed: (event) => emit('onFileFailed', event),
        onFilePushed: (event) => emit('onFilePushed', event),
        onProfileUpdated: (profile) => emit('onProfileUpdated', profile),
    };
}

function watchLocalChanges(refreshLocalChanges: () => unknown): () => void {
    const localEngine = getEngine();

    if (!localEngine || !isLocalEngine(localEngine)) {
        return () => undefined;
    }

    let active = true;
    let refreshing = false;
    const stopListening = localEngine.listeners.add({
        onLocalChangesUpdated: throttle(() => {
            if (!active || refreshing) {
                return;
            }

            refreshing = true;

            void Promise.resolve()
                .then(() => refreshLocalChanges())
                .catch(() => null)
                .finally(() => (refreshing = false));
        }, 100),
    });

    return () => {
        active = false;
        stopListening();
    };
}

export async function runSerializedSyncJob({
    config,
    callbacks,
    signal,
    onEvent,
    onProgress,
    refreshLocalChanges,
}: RunSerializedSyncJobOptions): Promise<SerializedSyncJobResult> {
    if (signal?.aborted) {
        return { cancelled: true, syncedDocumentUrls: [], syncedFileUrls: [] };
    }

    const restoredConfig = await restoreSyncJobConfig(config, {
        createPublicTypeIndex: callbacks?.createPublicTypeIndex
            ? async () => TypeIndex.hydrate(await callbacks.createPublicTypeIndex!())
            : undefined,
        createPrivateTypeIndex: callbacks?.createPrivateTypeIndex
            ? async () => TypeIndex.hydrate(await callbacks.createPrivateTypeIndex!())
            : undefined,
        resolveConflict: callbacks?.resolveConflict
            ? (conflict) => callbacks.resolveConflict!(serializeSyncConflict(conflict))
            : undefined,
    });

    if (signal?.aborted) {
        return { cancelled: true, syncedDocumentUrls: [], syncedFileUrls: [] };
    }

    const job = new SyncJob(restoredConfig);
    const cancel = () => void job.cancel();
    const stopWatchingLocalChanges = refreshLocalChanges ? watchLocalChanges(refreshLocalChanges) : null;

    if (onProgress) {
        job.listeners.add({ onUpdated: (progress) => onProgress(progress) });
    }

    if (onEvent) {
        job.listeners.add(createEventForwardingListener(onEvent));
    }

    signal?.addEventListener('abort', cancel, { once: true });

    job.completed.catch(() => null);

    try {
        await job.process();

        return serializeSyncJobResult(job.cancelled, job);
    } catch (error) {
        return {
            ...serializeSyncJobResult(job.cancelled, job),
            error: serializeError(error),
        };
    } finally {
        stopWatchingLocalChanges?.();
        signal?.removeEventListener('abort', cancel);
    }
}
