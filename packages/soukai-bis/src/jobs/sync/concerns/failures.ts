export type SyncFailureType = 'document' | 'file';
export type SyncFailureScope = 'own' | 'external';

export const FAILURE_EVENTS = {
    document: { own: 'onDocumentFailed', external: 'onExternalDocumentFailed' },
    file: { own: 'onFileFailed', external: 'onExternalFileFailed' },
} as const;

export function addSyncFailure(failures: Map<string, unknown[]>, url: string, error: unknown): void {
    failures.set(url, [...(failures.get(url) ?? []), error]);
}

export function warnSyncFailure(type: SyncFailureType, scope: SyncFailureScope, url: string, error: unknown): void {
    // oxlint-disable-next-line no-console
    console.warn(`Failed syncing ${scope === 'external' ? 'external ' : ''}${type} ${url}`, error);
}
