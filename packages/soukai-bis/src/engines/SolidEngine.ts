import {
    NotFound,
    SolidClient,
    SparqlUpdate,
    UnsuccessfulNetworkRequest,
    jsonldToQuads,
    quadsToTurtle,
} from '@noeldemartin/solid-utils';
import type { Fetch, JsonLD, JsonLDGraph, SolidDocument, SolidResponse } from '@noeldemartin/solid-utils';
import { Semaphore, isInstanceOf, parseDate, sleep } from '@noeldemartin/utils';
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

const retryAtByOrigin = new Map<string, number>();

export interface SolidEngineConfig {
    fetch?: Nullable<Fetch>;
    concurrency?: Nullable<number>;
    rateLimitsRetries?: Iterable<number> | false;
    rateLimitsMaxDelays?: number;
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
    private fetch: Fetch | null;
    private rateLimitsRetries: number[];
    private rateLimitsMaxDelays: number;

    public constructor(config: SolidEngineConfig = {}) {
        super();

        this.fetch = config.fetch ?? null;
        this.rateLimitsRetries =
            config.rateLimitsRetries === false ? [] : Array.from(config.rateLimitsRetries ?? [30, 20, 40]);
        this.rateLimitsMaxDelays = (config.rateLimitsMaxDelays ?? 60) * 1000;
        this.client = new SolidClient({
            fetch: (url: string, options?: RequestInit) => this.fetchWithRateLimits(url, options),
        });
        this.lock = new Semaphore(config.concurrency ?? 10);
    }

    public getFetch(): Fetch | null {
        return this.fetch;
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
            const response = await this.fetchWithRateLimits(url, { method: 'HEAD' });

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

    private async fetchWithRateLimits(url: string, options?: RequestInit): Promise<Response> {
        const fetch = this.requireFetch();

        if (this.rateLimitsRetries.length === 0) {
            return fetch(url, options);
        }

        const base = globalThis.location?.href;
        const origin = URL.canParse(url, base) ? new URL(url, base).origin : url;

        for (let retry = 0; ; retry++) {
            let remainingDelay = (retryAtByOrigin.get(origin) ?? 0) - Date.now();

            while (remainingDelay > 0) {
                await sleep(Math.min(remainingDelay, this.rateLimitsMaxDelays));
                remainingDelay = (retryAtByOrigin.get(origin) ?? 0) - Date.now();
            }

            retryAtByOrigin.delete(origin);

            const response = await fetch(url, options);

            if (response.status !== 429) {
                return response;
            }

            const retryDelaySeconds = this.rateLimitsRetries[retry];
            const serverDelay = this.getRetryAfterDelay(response) ?? 0;
            const scheduledDelay = (retryDelaySeconds ?? 0) * 1000;
            const delay = Math.min(Math.max(scheduledDelay, serverDelay), this.rateLimitsMaxDelays);

            if (delay > 0) {
                const retryAt = Date.now() + delay;

                retryAtByOrigin.set(origin, Math.max(retryAtByOrigin.get(origin) ?? 0, retryAt));
            }

            if (retryDelaySeconds === undefined) {
                return response;
            }

            void response.body?.cancel().catch(() => undefined);
        }
    }

    private getRetryAfterDelay(response: Response): number | undefined {
        const value = response.headers.get('Retry-After')?.trim() ?? '';

        if (/^\d+$/.test(value)) {
            const delay = Number(value) * 1000;

            return Number.isSafeInteger(delay) ? delay : undefined;
        }

        const date = /^[a-z]{3}/i.test(value) ? Date.parse(value) : NaN;

        return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
    }

    private getFileHeaders(options: SolidEngineFileOptions): Record<string, string> | undefined {
        return options.ifUnmodifiedSince
            ? { 'If-Unmodified-Since': options.ifUnmodifiedSince.toUTCString() }
            : undefined;
    }
}
