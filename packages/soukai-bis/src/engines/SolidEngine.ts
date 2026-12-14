import {
    NotFound,
    SolidClient,
    SparqlUpdate,
    UnsuccessfulNetworkRequest,
    jsonldToQuads,
    quadsToTurtle,
} from '@noeldemartin/solid-utils';
import type { Fetch, JsonLD, JsonLDGraph, SolidDocument, SolidResponse } from '@noeldemartin/solid-utils';
import { Semaphore, isInstanceOf, parseDate } from '@noeldemartin/utils';
import type { Nullable } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import DocumentAlreadyExistsError from 'soukai-bis/errors/DocumentAlreadyExistsError';
import DocumentNotFoundError from 'soukai-bis/errors/DocumentNotFoundError';
import FileAlreadyExistsError from 'soukai-bis/errors/FileAlreadyExistsError';
import FileNotFoundError from 'soukai-bis/errors/FileNotFoundError';
import PreconditionFailedError from 'soukai-bis/errors/PreconditionFailedError';
import { filterServerManagedQuads } from 'soukai-bis/lib/internals/server-managed';

import Engine from './Engine';
import type { CreateDocumentInContainerOptions, FileWriteOptions } from './Engine';
import { CLASS_MARKER } from './internals';
import type EngineOperation from './operations/EngineOperation';

export interface SolidEngineConfig {
    fetch?: Nullable<Fetch>;
    concurrency?: Nullable<number>;
}

export interface SolidEngineUpdateOptions {
    baseDocument?: SolidDocument;
}

export interface SolidEngineFileOptions {
    ifUnmodifiedSince?: Date;
}

export interface SolidFileMetadata {
    mimeType?: string;
    lastModifiedAt?: Date;
}

export default class SolidEngine extends Engine {
    public static readonly engineName = 'SolidEngine';
    public static [CLASS_MARKER] = 'SolidEngine';

    private client: SolidClient;
    private lock: Semaphore;

    public constructor(config: SolidEngineConfig = {}) {
        super();

        this.client = new SolidClient({ fetch: config.fetch ?? undefined });
        this.lock = new Semaphore(config.concurrency ?? 10);
    }

    public getFetch(): Fetch | null {
        return this.client.getFetch();
    }

    public requireFetch(): Fetch {
        return this.getFetch() ?? globalThis.fetch.bind(globalThis);
    }

    public async createDocument(url: string, contents: JsonLD | JsonLDGraph | Quad[]): Promise<SolidDocument> {
        return this.lock.run(async () => {
            const existingDocument = await this.client.readIfFound(url);

            if (existingDocument) {
                throw new DocumentAlreadyExistsError(url, existingDocument);
            }

            const originalQuads = Array.isArray(contents) ? contents : await jsonldToQuads(contents);
            const quads = filterServerManagedQuads(originalQuads, { isContainer: url.endsWith('/') });
            const body = quadsToTurtle(quads);

            return this.client.create(url, body, { method: url.endsWith('/') ? 'PUT' : 'PATCH' });
        });
    }

    public override async createDocumentInContainer(
        containerUrl: string,
        contents: JsonLD | JsonLDGraph | Quad[],
        { proposedUrl }: CreateDocumentInContainerOptions = {},
    ): Promise<SolidDocument> {
        const slug = proposedUrl ? this.assertContainerDocumentSlug(containerUrl, proposedUrl) : undefined;

        return this.lock.run(async () => {
            const quads = Array.isArray(contents) ? contents : await jsonldToQuads(contents);

            return this.client.createInContainer(containerUrl, quads, {
                slug,
                base: proposedUrl ?? undefined,
            });
        });
    }

    public updateDocument(
        url: string,
        operations: EngineOperation[],
        options: SolidEngineUpdateOptions = {},
    ): Promise<SolidResponse | null> {
        return this.lock.run(async () => {
            operations = this.filterServerManagedOperations(url, operations);
            operations = this.filterSupersededOperations(operations);

            if (operations.length === 0) {
                return null;
            }

            const document = options.baseDocument ?? (await this.client.readIfFound(url));

            if (!document) {
                throw new DocumentNotFoundError(url);
            }

            const sparql = new SparqlUpdate(document);

            for (const operation of operations) {
                operation.applyToSparql(sparql);
            }

            try {
                return await this.client.update(url.endsWith('/') ? document.getDescriptionUrl() : url, sparql, {
                    base: url,
                });
            } catch (error) {
                if (
                    isInstanceOf(error, UnsuccessfulNetworkRequest) &&
                    (error.response.status === 409 || error.response.status === 412)
                ) {
                    throw new PreconditionFailedError('writing', url);
                }

                throw error;
            }
        });
    }

    public readDocument(url: string): Promise<SolidDocument> {
        return this.lock.run(async () => {
            const document = await this.client.readIfFound(
                url,
                url.endsWith('/')
                    ? {
                          cache: 'reload',
                          headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
                      }
                    : undefined,
            );

            if (!document) {
                throw new DocumentNotFoundError(url);
            }

            return document;
        });
    }

    public deleteDocument(url: string): Promise<SolidResponse> {
        return this.lock.run(() => this.client.delete(url));
    }

    public writeFile(
        url: string,
        blob: Blob,
        options: FileWriteOptions & SolidEngineFileOptions = {},
    ): Promise<SolidResponse> {
        this.assertFileUrl(url);

        return this.lock.run(async () => {
            try {
                return await this.client.uploadFile(url, blob, {
                    contentType: options.mimeType,
                    headers: this.getFileHeaders(options),
                });
            } catch (error) {
                if (isInstanceOf(error, UnsuccessfulNetworkRequest) && error.response.status === 412) {
                    throw new PreconditionFailedError('writing', url);
                }

                throw error;
            }
        });
    }

    public createFile(url: string, blob: Blob, options: FileWriteOptions = {}): Promise<SolidResponse> {
        this.assertFileUrl(url);

        return this.lock.run(async () => {
            try {
                return await this.client.uploadFile(url, blob, { contentType: options.mimeType, overwrite: false });
            } catch (error) {
                if (isInstanceOf(error, UnsuccessfulNetworkRequest) && error.response.status === 412) {
                    throw new FileAlreadyExistsError(url);
                }

                throw error;
            }
        });
    }

    public readFile(url: string): Promise<Blob> {
        return this.lock.run(async () => {
            try {
                return await this.client.readFile(url);
            } catch (error) {
                if (isInstanceOf(error, NotFound)) {
                    throw new FileNotFoundError(url);
                }

                throw error;
            }
        });
    }

    public readFileMetadata(url: string): Promise<SolidFileMetadata | null> {
        return this.lock.run(async () => {
            const response = await this.requireFetch()(url, { method: 'HEAD' });

            if (!response.ok) {
                return null;
            }

            return {
                mimeType: response.headers.get('Content-Type')?.split(';')[0]?.trim() || undefined,
                lastModifiedAt: parseDate(response.headers.get('Last-Modified')) ?? undefined,
            };
        });
    }

    public deleteFile(url: string, options: SolidEngineFileOptions = {}): Promise<SolidResponse> {
        this.assertFileUrl(url);

        return this.lock.run(async () => {
            try {
                return await this.client.delete(url, { headers: this.getFileHeaders(options) });
            } catch (error) {
                if (isInstanceOf(error, UnsuccessfulNetworkRequest) && error.response.status === 404) {
                    return { headers: error.response.headers };
                }

                if (isInstanceOf(error, UnsuccessfulNetworkRequest) && error.response.status === 412) {
                    throw new PreconditionFailedError('deleting', url);
                }

                throw error;
            }
        });
    }

    private getFileHeaders(options: SolidEngineFileOptions): Record<string, string> | undefined {
        return options.ifUnmodifiedSince
            ? { 'If-Unmodified-Since': options.ifUnmodifiedSince.toUTCString() }
            : undefined;
    }
}
