import type { SolidDocument } from '@noeldemartin/solid-utils';
import { applyStrictChecks, isInstanceOf, urlRoute } from '@noeldemartin/utils';
import type Engine from 'soukai-bis/engines/Engine';
import type { ReadDocumentsOptions } from 'soukai-bis/engines/Engine';
import DocumentNotFoundError from 'soukai-bis/errors/DocumentNotFoundError';
import { ZodError } from 'zod';

export async function findInDocument<T>(
    engine: Engine,
    url: string,
    hydrate: (document: SolidDocument) => Promise<T | null>,
): Promise<T | null> {
    try {
        const document = await engine.readDocument(urlRoute(url));

        return await hydrate(document);
    } catch (error) {
        if (applyStrictChecks() && !isInstanceOf(error, DocumentNotFoundError) && !isInstanceOf(error, ZodError)) {
            throw error;
        }

        return null;
    }
}

export async function loadAllFromDocuments<T>(
    engine: Engine,
    query: ReadDocumentsOptions,
    hydrate: (document: SolidDocument) => Promise<T[]>,
    onDocumentError?: (error: unknown, documentUrl: string) => unknown,
): Promise<T[]> {
    try {
        const documents = await engine.readDocuments(query);
        const models = await Promise.all(
            Object.values(documents).map(async (document) => {
                try {
                    return await hydrate(document);
                } catch (error) {
                    if (!onDocumentError) {
                        throw error;
                    }

                    onDocumentError(error, document.url);

                    return [];
                }
            }),
        );

        return models.flat();
    } catch (error) {
        if (!isInstanceOf(error, DocumentNotFoundError)) {
            throw error;
        }

        return [];
    }
}
