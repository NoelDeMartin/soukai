export interface SyncFailures {
    failedDocuments: Record<string, unknown[]>;
    failedFiles: Record<string, unknown[]>;
    failedExternalDocuments: Record<string, unknown[]>;
    failedExternalFiles: Record<string, unknown[]>;
}

export function emptySyncFailures(): SyncFailures {
    return { failedDocuments: {}, failedFiles: {}, failedExternalDocuments: {}, failedExternalFiles: {} };
}
