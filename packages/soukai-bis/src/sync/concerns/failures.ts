export interface SyncFailures {
    failedDocuments: Record<string, unknown[]>;
    failedFiles: Record<string, unknown[]>;
}

export function emptySyncFailures(): SyncFailures {
    return { failedDocuments: {}, failedFiles: {} };
}

export function hasSyncFailures({ failedDocuments, failedFiles }: SyncFailures): boolean {
    return Object.keys(failedDocuments).length > 0 || Object.keys(failedFiles).length > 0;
}
