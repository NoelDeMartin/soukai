import { fakeDocumentUrl } from '@noeldemartin/testing';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import SolidEngine from './SolidEngine';

describe('SolidEngine rate limiting', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    it('returns null from getFetch and uses global fetch when no fetch is configured', async () => {
        const url = fakeDocumentUrl();
        const throttledResponse = new Response(null, { status: 429, headers: { 'Retry-After': '10' } });
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(throttledResponse)
            .mockResolvedValueOnce(new Response(null));
        const engine = new SolidEngine();

        expect(engine.getFetch()).toBeNull();
        await expect(engine.requireFetch()(url)).resolves.toBe(throttledResponse);
        await expect(engine.readFileMetadata(url)).resolves.toBeDefined();
        expect(fetch).toHaveBeenLastCalledWith(url, { method: 'HEAD' });
    });

    it('pauses requests to the throttled origin before retrying a document read', async () => {
        const documentUrl = 'https://pod.example/document';
        const fileUrl = 'https://pod.example/file';
        const otherFileUrl = 'https://other.example/file';
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
            .mockImplementation(async () => new Response(''));
        const engine = new SolidEngine({ fetch, rateLimitsRetries: [5], rateLimitsMaxDelays: 20 });

        expect(engine.getFetch()).toBe(fetch);
        expect(engine.requireFetch()).toBe(fetch);

        const document = engine.readDocument(documentUrl);
        await vi.advanceTimersByTimeAsync(0);

        const metadata = engine.readFileMetadata(fileUrl);
        await engine.readFileMetadata(otherFileUrl);
        await vi.advanceTimersByTimeAsync(9_999);

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch).toHaveBeenLastCalledWith(otherFileUrl, { method: 'HEAD' });

        await vi.advanceTimersByTimeAsync(1);

        await expect(document).resolves.toBeDefined();
        await expect(metadata).resolves.toBeDefined();
        expect(fetch).toHaveBeenCalledTimes(4);
        expect(fetch).toHaveBeenCalledWith(fileUrl, { method: 'HEAD' });
    });

    it('replays a file write after the HTTP date in Retry-After', async () => {
        const url = fakeDocumentUrl();
        const body = new Blob(['image'], { type: 'image/png' });
        const retryAfter = new Date(Date.now() + 10_000).toUTCString();
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } }))
            .mockResolvedValueOnce(new Response(null, { status: 201 }));
        const engine = new SolidEngine({ fetch, rateLimitsRetries: [5], rateLimitsMaxDelays: 20 });

        const upload = engine.createFile(url, body);
        await vi.advanceTimersByTimeAsync(Date.parse(retryAfter) - Date.now() - 1);
        expect(fetch).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);

        await upload;
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch.mock.calls[1]).toEqual(fetch.mock.calls[0]);
        expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: 'PUT', body }));
    });

    it('uses the configured schedule and stops retrying after the last delay', async () => {
        const url = fakeDocumentUrl();
        const fetch = vi.fn(async () => new Response(null, { status: 429 }));
        const engine = new SolidEngine({ fetch, rateLimitsRetries: [2, 10], rateLimitsMaxDelays: 7 });

        const failure = expect(engine.readFile(url)).rejects.toMatchObject({ cause: { response: { status: 429 } } });

        await vi.advanceTimersByTimeAsync(1_999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(fetch).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(6_999);
        expect(fetch).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);

        await failure;
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('caps Retry-After at the configured maximum delay', async () => {
        const url = fakeDocumentUrl();
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '864000' } }))
            .mockResolvedValueOnce(new Response(null));
        const engine = new SolidEngine({ fetch, rateLimitsRetries: [5], rateLimitsMaxDelays: 15 });

        const metadata = engine.readFileMetadata(url);
        await vi.advanceTimersByTimeAsync(14_999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        await expect(metadata).resolves.toBeDefined();
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each([
        { label: 'false', rateLimitsRetries: false },
        { label: 'an empty array', rateLimitsRetries: [] },
    ] as const)('skips retries and cooldown when configured with $label', async ({ rateLimitsRetries }) => {
        const url = fakeDocumentUrl();
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
            .mockResolvedValueOnce(new Response(null));
        const engine = new SolidEngine({ fetch, rateLimitsRetries });
        const retryingEngine = new SolidEngine({ fetch, rateLimitsRetries: [5] });

        await expect(engine.readFile(url)).rejects.toMatchObject({ cause: { response: { status: 429 } } });
        expect(fetch).toHaveBeenCalledTimes(1);
        await expect(retryingEngine.readFileMetadata(url)).resolves.toBeDefined();
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
