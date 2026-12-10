export type SyncFailureType = 'document' | 'file';

export const FAILURE_EVENTS = {
    document: 'onDocumentFailed',
    file: 'onFileFailed',
} as const;

export function addSyncFailure(failures: Map<string, unknown[]>, url: string, error: unknown): void {
    failures.set(url, [...(failures.get(url) ?? []), error]);
}

export function warnSyncFailure(type: SyncFailureType, url: string, error: unknown, isExternal: boolean): void {
    // oxlint-disable-next-line no-console
    console.warn(`Failed syncing ${isExternal ? 'external ' : ''}${type} ${url}`, error);
}
