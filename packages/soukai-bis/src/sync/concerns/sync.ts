import { invade } from '@noeldemartin/utils';
import type { LocalChangeset } from 'soukai-bis/engines/LocalEngine';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import SyncFailuresError from 'soukai-bis/errors/SyncFailuresError';
import { FAILURE_EVENTS, warnSyncFailure } from 'soukai-bis/jobs/sync/concerns/failures';
import type { SyncFailureType } from 'soukai-bis/jobs/sync/concerns/failures';
import SyncJob from 'soukai-bis/jobs/sync/SyncJob';
import type { DocumentFailedEvent, FileFailedEvent, SyncJobConfig } from 'soukai-bis/jobs/sync/SyncJob';
import { dispatch } from 'soukai-bis/jobs/utils';
import Person from 'soukai-bis/models/identity/Person';
import type TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import type { ModelConstructor } from 'soukai-bis/models/types';
import type SyncSession from 'soukai-bis/sync/SyncSession';

import { findContainerUrls, setContainerUrls } from './container-urls';
import { emptySyncFailures, hasSyncFailures } from './failures';
import type { SyncFailures } from './failures';
import { haveSameChangesets } from './local-changes';

const MAX_JOBS_PER_SYNC = 3;

export interface SyncTypeIndexes {
    publicTypeIndexes: TypeIndex[];
    privateTypeIndexes: TypeIndex[];
}

interface JobsResult {
    cancelled: boolean;
    pendingChangesets: LocalChangeset[];
    typeIndexes: TypeIndex[];
    modelsWithFailedRegistration: Set<ModelConstructor>;
    registrationError: unknown;
}

function invaded(session: SyncSession) {
    return invade(session, [
        '_error',
        '_failures',
        '_syncing',
        '_activeJob',
        '_setupError',
        'emit',
        'models',
        'previousSyncPendingChangesets',
        'pushLocalChanges',
        'config',
        'listeners',
        'profileManager',
        'service',
    ]);
}

function getJobConfig(session: SyncSession, typeIndexes: SyncTypeIndexes): SyncJobConfig {
    const { config, profileManager, models, service } = invaded(session);

    return {
        ...typeIndexes,
        sources: service.sources,
        fixMalformedAttributes: service.fixMalformedAttributes,
        maxErrors: config.maxErrors,
        maxExternalErrors: config.maxExternalErrors,
        userProfile: profileManager.getProfile(),
        createPublicTypeIndex: profileManager.createPublicTypeIndex?.bind(profileManager),
        createPrivateTypeIndex: profileManager.createPrivateTypeIndex?.bind(profileManager),
        resolveConflict: config.resolveConflict?.bind(config),
        applicationModels: models,
        runner: service.jobRunner ?? undefined,
    };
}

async function runJob(
    session: SyncSession,
    job: SyncJob,
    result: Pick<JobsResult, 'typeIndexes' | 'modelsWithFailedRegistration' | 'registrationError'>,
): Promise<void> {
    const pushedFileUrls = new Set<string>();

    job.listeners.add({
        onModelsRegistered: (event) => {
            const index = result.typeIndexes.findIndex((typeIndex) => typeIndex.url === event.typeIndex.url);

            if (index === -1) {
                result.typeIndexes.push(event.typeIndex);
            } else {
                result.typeIndexes[index] = event.typeIndex;
            }

            return invaded(session).emit('onModelsRegistered', event);
        },
        onModelsRegistrationFailed: (event) => {
            result.registrationError ??= event.error;
            event.models.forEach((modelClass) => result.modelsWithFailedRegistration.add(modelClass));

            return invaded(session).emit('onModelsRegistrationFailed', event);
        },
        onDocumentFailed: async (event) => {
            await addFailure(session, 'failedDocuments', event.url, event.error);
            warnUnhandledFailure(session, 'document', event);
            await invaded(session).emit('onDocumentFailed', event);
        },
        onFileFailed: async (event) => {
            await addFailure(session, 'failedFiles', event.url, event.error);
            warnUnhandledFailure(session, 'file', event);
            await invaded(session).emit('onFileFailed', event);
        },
        onProfileUpdated: (profile) => invaded(session).profileManager.onProfileUpdated?.(profile),
        onDocumentUpdated: (url) => invaded(session).emit('onDocumentUpdated', url),
        onDocumentDeleted: (url) => invaded(session).emit('onDocumentDeleted', url),
        onFilePushed: (event) => {
            pushedFileUrls.add(event.url);

            return invaded(session).emit('onFilePushed', event);
        },
    });

    try {
        await dispatch(job);
    } finally {
        for (const url of job.syncedFileUrls) {
            if (pushedFileUrls.has(url)) {
                continue;
            }

            await invaded(session).emit('onFileUpdated', url);
        }
    }
}

export async function findTypeIndexes(session: SyncSession): Promise<SyncTypeIndexes> {
    const { profileManager } = invaded(session);

    if (profileManager.findTypeIndexes) {
        return profileManager.findTypeIndexes();
    }

    const person = Person.createFromProfile(profileManager.getProfile());
    const [publicTypeIndexes, privateTypeIndexes] = await Promise.all([
        person.findPublicTypeIndexes(),
        person.findPrivateTypeIndexes(),
    ]);

    return { publicTypeIndexes, privateTypeIndexes };
}

async function addFailure(
    session: SyncSession,
    property: keyof SyncFailures,
    url: string,
    error: unknown,
): Promise<void> {
    const failures = invaded(session)._failures;
    const updatedFailures = { ...failures[property], [url]: [...(failures[property][url] ?? []), error] };

    invaded(session)._failures = { ...failures, [property]: updatedFailures };

    await invaded(session).emit('onUpdated', { [property]: updatedFailures });
}

function warnUnhandledFailure(
    session: SyncSession,
    type: SyncFailureType,
    { url, error, isExternal }: DocumentFailedEvent | FileFailedEvent,
): void {
    const event = FAILURE_EVENTS[type];
    const { config, listeners } = invaded(session);

    if (typeof config[event] === 'function' || listeners?.hasListeners(event)) {
        return;
    }

    warnSyncFailure(type, url, error, isExternal);
}

async function clearFailures(session: SyncSession): Promise<void> {
    if (Object.values(invaded(session)._failures).every((failures) => Object.keys(failures).length === 0)) {
        return;
    }

    invaded(session)._failures = emptySyncFailures();

    await invaded(session).emit('onUpdated', emptySyncFailures());
}

async function setActiveJob(session: SyncSession, job: SyncJob | null): Promise<void> {
    invaded(session)._activeJob = job;

    await invaded(session).emit('onUpdated', { activeJob: job });
}

async function runJobs(session: SyncSession): Promise<JobsResult> {
    const result: JobsResult = {
        cancelled: false,
        pendingChangesets: await requireLocalEngine().getLocalChangesets(),
        typeIndexes: [],
        modelsWithFailedRegistration: new Set(),
        registrationError: null,
    };
    let jobs = 0;
    let previousChangesets: LocalChangeset[] = [];

    do {
        const typeIndexes = await findTypeIndexes(session);

        if (!session.isActive()) {
            return { ...result, cancelled: true, pendingChangesets: await requireLocalEngine().getLocalChangesets() };
        }

        const job = new SyncJob(getJobConfig(session, typeIndexes));

        await clearFailures(session);

        result.typeIndexes = [...typeIndexes.publicTypeIndexes, ...typeIndexes.privateTypeIndexes];
        result.modelsWithFailedRegistration = new Set();
        result.registrationError = null;
        await setActiveJob(session, job);
        await runJob(session, job, result);

        if (job.cancelled) {
            return { ...result, cancelled: true, pendingChangesets: await requireLocalEngine().getLocalChangesets() };
        }

        await setActiveJob(session, null);

        previousChangesets = result.pendingChangesets;
        result.pendingChangesets = await requireLocalEngine().getLocalChangesets();

        jobs++;
    } while (
        result.pendingChangesets.length > 0 &&
        !haveSameChangesets(result.pendingChangesets, previousChangesets) &&
        jobs < MAX_JOBS_PER_SYNC
    );

    return result;
}

export async function runSync(session: SyncSession): Promise<void> {
    let cancelled = false;
    let syncError: unknown = null;
    let registrationError: unknown = null;
    const clearSetupError = invaded(session).service.setupOngoing && invaded(session)._setupError !== null;

    invaded(session).pushLocalChanges.cancel();
    invaded(session)._syncing = true;
    invaded(session)._error = null;
    invaded(session)._failures = emptySyncFailures();

    if (clearSetupError) {
        invaded(session)._setupError = null;
    }

    await invaded(session).emit('onUpdated', {
        syncing: true,
        status: session.status,
        error: null,
        ...(clearSetupError ? { setupError: null } : {}),
        ...emptySyncFailures(),
    });

    try {
        await invaded(session).emit('onSyncStarted');

        const result = await runJobs(session);

        invaded(session).previousSyncPendingChangesets = result.pendingChangesets;
        cancelled = result.cancelled;
        registrationError = result.registrationError;

        if (cancelled) {
            return;
        }

        await setContainerUrls(
            session,
            findContainerUrls(session, result.typeIndexes, result.modelsWithFailedRegistration),
        );
        await invade(invaded(session).service, ['completeSetup']).completeSetup();
    } catch (error) {
        const isSetupOngoing = invaded(session).service.setupOngoing;

        syncError = error;
        invaded(session).previousSyncPendingChangesets = await requireLocalEngine().getLocalChangesets();
        invaded(session)._error = error;

        if (isSetupOngoing) {
            invaded(session)._setupError = error;
        }

        await invaded(session).emit('onUpdated', {
            error,
            ...(isSetupOngoing ? { setupError: error } : {}),
        });
        await invaded(session).emit('onSyncFailed', error);
    } finally {
        invaded(session)._syncing = false;

        await invaded(session).emit('onUpdated', { syncing: false, status: session.status });

        if (session.activeJob) {
            await setActiveJob(session, null);
        }

        await session.refreshLocalChanges();

        const currentFailures = invaded(session)._failures;
        const failures = hasSyncFailures(currentFailures) ? new SyncFailuresError(currentFailures) : null;

        await invaded(session).emit('onSyncCompleted', {
            cancelled,
            error: syncError,
            registrationError,
            failures,
        });
    }
}
