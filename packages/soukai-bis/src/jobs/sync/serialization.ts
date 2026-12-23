import {
    MalformedSolidDocument,
    NetworkRequestFailed,
    NotFound,
    SolidDocument,
    Unauthorized,
    UnauthorizedPreferencesFile,
    UnsuccessfulNetworkRequest,
    UnsupportedAuthorizationProtocol,
    quadsToTurtle,
    turtleToQuadsSync,
} from '@noeldemartin/solid-utils';
import type { CompleteSolidUserProfile } from '@noeldemartin/solid-utils';
import { silenced, toError } from '@noeldemartin/utils';
import * as SoukaiErrors from 'soukai-bis/errors';
import { hydrateModel, serializeModel } from 'soukai-bis/models/concerns/serialization';
import type { SerializedModel } from 'soukai-bis/models/concerns/serialization';
import TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import { requireBootedModel } from 'soukai-bis/models/registry';

import { restoreSyncSource, serializeSyncSource } from './sources';
import type { SerializedSyncSource } from './sources';
import { isFileConflict } from './SyncJob';
import type {
    DocumentFailedEvent,
    FileFailedEvent,
    ModelRegistrationMode,
    SyncApplicationModel,
    SyncConflict,
    SyncJobConfig,
    SyncJobListener,
    SyncJobResult,
} from './SyncJob';
import type { SerializedSyncJobResult, SyncJobRunnerEvent, SyncJobRunnerResult } from './SyncJobRunner';

const NON_CLONEABLE_ERROR_TYPES = new Set(['RelationNotLoadedError']);
const errorPrototypes = new Map<string, Error>(
    Object.entries({
        ...SoukaiErrors,
        MalformedSolidDocument,
        NetworkRequestFailed,
        NotFound,
        Unauthorized,
        UnauthorizedPreferencesFile,
        UnsuccessfulNetworkRequest,
        UnsupportedAuthorizationProtocol,
        RangeError,
        ReferenceError,
        SyntaxError,
        TypeError,
    })
        .filter(([type]) => !NON_CLONEABLE_ERROR_TYPES.has(type))
        .map(([type, errorClass]) => [type, errorClass.prototype] as const),
);
const errorTypes = new Map(Array.from(errorPrototypes, ([type, prototype]) => [prototype, type]));

type PlainSyncJobConfig = Omit<
    SyncJobConfig,
    | 'publicTypeIndexes'
    | 'privateTypeIndexes'
    | 'applicationModels'
    | 'sources'
    | 'createPublicTypeIndex'
    | 'createPrivateTypeIndex'
    | 'resolveConflict'
    | 'runner'
>;

type SyncJobEventArgs<TEvent extends SyncJobRunnerEvent> = Parameters<Required<SyncJobListener>[TEvent]>;
type RestoredSyncJobEvent = {
    [TEvent in SyncJobRunnerEvent]: [TEvent, ...SyncJobEventArgs<TEvent>];
}[SyncJobRunnerEvent];

function mapFailureGroups<T, TResult>(
    groups: Record<string, T[]>,
    map: (error: T) => TResult,
): Record<string, TResult[]> {
    return Object.fromEntries(Object.entries(groups).map(([url, errors]) => [url, errors.map(map)]));
}

function modelNames(models: { modelName: string }[]): string[] {
    return models.map((model) => model.modelName);
}

export interface SerializedError {
    name: string;
    message: string;
    stack?: string;
    type?: string;
    fields?: Record<string, unknown>;
    cause?: SerializedError;
    errors?: SerializedError[];
    document?: SerializedSolidDocument;
    response?: { url: string; status: number; statusText: string; headers: [string, string][] };
    failures?: { failedDocuments: Record<string, SerializedError[]>; failedFiles: Record<string, SerializedError[]> };
}

export interface SerializedSolidDocument {
    url: string;
    turtle: string;
    headers: [string, string][];
}

export interface SerializedSyncApplicationModel extends Omit<SyncApplicationModel, 'model'> {
    modelName: string;
    defaultContainerUrl: string;
}

export interface SerializedSyncJobConfig extends PlainSyncJobConfig {
    publicTypeIndexes?: SerializedModel[];
    privateTypeIndexes?: SerializedModel[];
    applicationModels: SerializedSyncApplicationModel[];
    sources?: SerializedSyncSource[];
    callbacks: { createPublicTypeIndex: boolean; createPrivateTypeIndex: boolean; resolveConflict: boolean };
}

export type SyncJobConfigCallbacks = Pick<
    SyncJobConfig,
    'createPublicTypeIndex' | 'createPrivateTypeIndex' | 'resolveConflict'
>;

export type SerializedSyncConflict =
    | (Omit<Extract<SyncConflict, { localDocument: unknown }>, 'localDocument' | 'remoteDocument' | 'model'> & {
          localDocument: SerializedSolidDocument;
          remoteDocument: SerializedSolidDocument;
          model: SerializedModel | null;
      })
    | Extract<SyncConflict, { localFile: unknown }>;

export type SerializedSyncJobEvent =
    | { event: 'onModelsRegistered'; typeIndex: SerializedModel; modelNames: string[]; mode: ModelRegistrationMode }
    | {
          event: 'onModelsRegistrationFailed';
          modelNames: string[];
          error: SerializedError;
          mode: ModelRegistrationMode;
      }
    | { event: 'onDocumentUpdated' | 'onDocumentDeleted'; url: string }
    | {
          event: 'onDocumentFailed' | 'onFileFailed';
          failure: Omit<DocumentFailedEvent | FileFailedEvent, 'error'> & { error: SerializedError };
      }
    | { event: 'onFilePushed'; url: string; blob: Blob }
    | { event: 'onProfileUpdated'; profile: CompleteSolidUserProfile };

export function serializeError(error: unknown): SerializedError {
    const realError = toError(error);
    const { name, message, stack, cause } = realError;
    const type = errorTypes.get(Object.getPrototypeOf(realError));
    const serialized: SerializedError = {
        name,
        message,
        stack,
        type,
        ...(cause !== undefined ? { cause: serializeError(cause) } : {}),
        ...(realError instanceof AggregateError ? { errors: realError.errors.map(serializeError) } : {}),
    };

    if (type) {
        const fields = Object.fromEntries(
            Object.entries(realError).filter(([key]) => !['name', 'message', 'stack', 'cause'].includes(key)),
        );

        if (realError instanceof SoukaiErrors.DocumentAlreadyExistsError) {
            serialized.document = serializeSolidDocument(realError.document);
            delete fields.document;
        } else if (realError instanceof UnsuccessfulNetworkRequest) {
            const { url, status, statusText, headers } = realError.response;

            serialized.response = { url, status, statusText, headers: serializeHeaders(headers) };
            delete fields.response;
        } else if (realError instanceof SoukaiErrors.SyncFailuresError) {
            serialized.failures = {
                failedDocuments: mapFailureGroups(realError.failedDocuments, serializeError),
                failedFiles: mapFailureGroups(realError.failedFiles, serializeError),
            };
            delete fields.failedDocuments;
            delete fields.failedFiles;
        }

        const cloneField = silenced((key: string, value: unknown) => {
            (serialized.fields ??= {})[key] = structuredClone(value);
        });

        for (const [key, value] of Object.entries(fields)) {
            cloneField(key, value);
        }
    }

    return serialized;
}

export function restoreError(serialized: SerializedError): Error {
    const { name, message, stack, type, fields, cause, errors, document, response, failures } = serialized;
    const options = cause && { cause: restoreError(cause) };
    const error = errors ? new AggregateError(errors.map(restoreError), message, options) : new Error(message, options);
    const prototype = type && errorPrototypes.get(type);

    if (prototype) {
        Object.setPrototypeOf(error, prototype);
        Object.assign(error, fields);
    }

    if (document) {
        Object.assign(error, { document: restoreSolidDocument(document) });
    }

    if (response) {
        const restored = response.status === 0 ? Response.error() : new Response(null, response);

        Object.assign(error, { response: Object.defineProperty(restored, 'url', { value: response.url }) });
    }

    if (failures) {
        Object.assign(error, {
            failedDocuments: mapFailureGroups(failures.failedDocuments, restoreError),
            failedFiles: mapFailureGroups(failures.failedFiles, restoreError),
        });
    }

    return Object.assign(error, stack !== undefined ? { name, stack } : { name });
}

export function serializeHeaders(headers: Headers): [string, string][] {
    const entries: [string, string][] = [];

    headers.forEach((value, name) => entries.push([name, value]));

    return entries;
}

export function serializeSolidDocument(document: SolidDocument): SerializedSolidDocument {
    return {
        url: document.url,
        turtle: quadsToTurtle(document.getQuads()),
        headers: serializeHeaders(document.headers),
    };
}

export function restoreSolidDocument({ url, turtle, headers }: SerializedSolidDocument): SolidDocument {
    return new SolidDocument(url, turtleToQuadsSync(turtle), new Headers(headers));
}

export function serializeSyncJobConfig(config: SyncJobConfig): SerializedSyncJobConfig {
    const { publicTypeIndexes, privateTypeIndexes, applicationModels, sources } = config;

    const plainConfig = {
        userProfile: config.userProfile,
        maxErrors: config.maxErrors,
        maxExternalErrors: config.maxExternalErrors,
        concurrency: config.concurrency,
        lastModifiedTolerance: config.lastModifiedTolerance,
        fixMalformedAttributes: config.fixMalformedAttributes,
    } satisfies { [K in keyof Required<PlainSyncJobConfig>]: PlainSyncJobConfig[K] };

    return {
        ...plainConfig,
        publicTypeIndexes: publicTypeIndexes?.map((typeIndex) => typeIndex.serialize()),
        privateTypeIndexes: privateTypeIndexes?.map((typeIndex) => typeIndex.serialize()),
        applicationModels: applicationModels.map(({ model, ...syncModel }) => ({
            ...syncModel,
            modelName: model.modelName,
            defaultContainerUrl: model.defaultContainerUrl,
        })),
        sources: sources?.map(serializeSyncSource),
        callbacks: {
            createPublicTypeIndex: !!config.createPublicTypeIndex,
            createPrivateTypeIndex: !!config.createPrivateTypeIndex,
            resolveConflict: !!config.resolveConflict,
        },
    };
}

export async function restoreSyncJobConfig(
    serialized: SerializedSyncJobConfig,
    callbacks: SyncJobConfigCallbacks,
): Promise<SyncJobConfig> {
    const {
        publicTypeIndexes,
        privateTypeIndexes,
        applicationModels,
        sources,
        callbacks: availableCallbacks,
        ...plainConfig
    } = serialized;

    return {
        ...plainConfig,
        publicTypeIndexes:
            publicTypeIndexes &&
            (await Promise.all(publicTypeIndexes.map((typeIndex) => TypeIndex.hydrate(typeIndex)))),
        privateTypeIndexes:
            privateTypeIndexes &&
            (await Promise.all(privateTypeIndexes.map((typeIndex) => TypeIndex.hydrate(typeIndex)))),
        applicationModels: applicationModels.map(({ modelName, defaultContainerUrl, ...syncModel }) => {
            const model = requireBootedModel(modelName);

            model.defaultContainerUrl = defaultContainerUrl;

            return { ...syncModel, model };
        }),
        sources: sources?.map(restoreSyncSource),
        createPublicTypeIndex: availableCallbacks.createPublicTypeIndex ? callbacks.createPublicTypeIndex : undefined,
        createPrivateTypeIndex: availableCallbacks.createPrivateTypeIndex
            ? callbacks.createPrivateTypeIndex
            : undefined,
        resolveConflict: availableCallbacks.resolveConflict ? callbacks.resolveConflict : undefined,
    };
}

export function serializeSyncConflict(conflict: SyncConflict): SerializedSyncConflict {
    if (isFileConflict(conflict)) {
        return conflict;
    }

    return {
        ...conflict,
        localDocument: serializeSolidDocument(conflict.localDocument),
        remoteDocument: serializeSolidDocument(conflict.remoteDocument),
        model: conflict.model && serializeModel(conflict.model),
    };
}

export async function restoreSyncConflict(serialized: SerializedSyncConflict): Promise<SyncConflict> {
    if ('localFile' in serialized) {
        return serialized;
    }

    return {
        ...serialized,
        localDocument: restoreSolidDocument(serialized.localDocument),
        remoteDocument: restoreSolidDocument(serialized.remoteDocument),
        model: serialized.model && (await hydrateModel(serialized.model)),
    };
}

export function serializeSyncJobEvent<TEvent extends SyncJobRunnerEvent>(
    event: TEvent,
    ...args: SyncJobEventArgs<TEvent>
): SerializedSyncJobEvent {
    const eventArgs = [event, ...args] as unknown as RestoredSyncJobEvent;

    switch (eventArgs[0]) {
        case 'onModelsRegistered': {
            const { typeIndex, models, mode } = eventArgs[1];

            return { event: eventArgs[0], typeIndex: typeIndex.serialize(), modelNames: modelNames(models), mode };
        }
        case 'onModelsRegistrationFailed': {
            const { models, error, mode } = eventArgs[1];

            return { event: eventArgs[0], modelNames: modelNames(models), error: serializeError(error), mode };
        }
        case 'onDocumentUpdated':
        case 'onDocumentDeleted':
            return { event: eventArgs[0], url: eventArgs[1] };
        case 'onDocumentFailed':
        case 'onFileFailed':
            return { event: eventArgs[0], failure: { ...eventArgs[1], error: serializeError(eventArgs[1].error) } };
        case 'onFilePushed':
            return { event: eventArgs[0], ...eventArgs[1] };
        case 'onProfileUpdated':
            return { event: eventArgs[0], profile: eventArgs[1] };
    }
}

export async function restoreSyncJobEvent(serialized: SerializedSyncJobEvent): Promise<RestoredSyncJobEvent> {
    switch (serialized.event) {
        case 'onModelsRegistered':
            return [
                serialized.event,
                {
                    typeIndex: await TypeIndex.hydrate(serialized.typeIndex),
                    models: serialized.modelNames.map((modelName) => requireBootedModel(modelName)),
                    mode: serialized.mode,
                },
            ];
        case 'onModelsRegistrationFailed':
            return [
                serialized.event,
                {
                    models: serialized.modelNames.map((modelName) => requireBootedModel(modelName)),
                    error: restoreError(serialized.error),
                    mode: serialized.mode,
                },
            ];
        case 'onDocumentUpdated':
        case 'onDocumentDeleted':
            return [serialized.event, serialized.url];
        case 'onDocumentFailed':
        case 'onFileFailed':
            return [serialized.event, { ...serialized.failure, error: restoreError(serialized.failure.error) }];
        case 'onFilePushed':
            return [serialized.event, { url: serialized.url, blob: serialized.blob }];
        case 'onProfileUpdated':
            return [serialized.event, serialized.profile];
    }
}

export function serializeSyncJobResult(
    cancelled: boolean,
    result: Pick<SyncJobResult, 'syncedDocumentUrls' | 'syncedFileUrls'>,
): SerializedSyncJobResult {
    return {
        cancelled,
        syncedDocumentUrls: Array.from(result.syncedDocumentUrls),
        syncedFileUrls: Array.from(result.syncedFileUrls),
    };
}

export function restoreSyncJobResult(result: SerializedSyncJobResult): SyncJobRunnerResult {
    return {
        cancelled: result.cancelled,
        syncedDocumentUrls: result.syncedDocumentUrls,
        syncedFileUrls: result.syncedFileUrls,
        ...(result.error ? { error: restoreError(result.error) } : {}),
    };
}

export type { SerializedModel };
