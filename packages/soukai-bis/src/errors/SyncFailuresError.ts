import type { SyncFailures } from 'soukai-bis/sync/concerns/failures';

import SoukaiError from './SoukaiError';

export default class SyncFailuresError extends SoukaiError {
    private static getFailedUrlsMessage(urls: string[], singular: string, plural: string): string | null {
        if (urls.length === 0) {
            return null;
        }

        const resource = urls.length === 1 ? singular : plural;

        return [`The following ${resource} failed to sync:`, '', ...urls.map((url) => `- ${url}`)].join('\n');
    }

    public readonly failedDocuments: Record<string, unknown[]>;
    public readonly failedFiles: Record<string, unknown[]>;

    constructor({ failedDocuments, failedFiles }: SyncFailures) {
        const errors = [...Object.values(failedDocuments), ...Object.values(failedFiles)].flat();
        const message = [
            SyncFailuresError.getFailedUrlsMessage(Object.keys(failedDocuments), 'document', 'documents'),
            SyncFailuresError.getFailedUrlsMessage(Object.keys(failedFiles), 'file', 'files'),
        ]
            .filter(Boolean)
            .join('\n\n');

        super(message, {
            cause: errors.length === 1 ? errors[0] : new AggregateError(errors, `${errors.length} errors during sync.`),
        });

        this.failedDocuments = failedDocuments;
        this.failedFiles = failedFiles;
    }
}
