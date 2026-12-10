import { describe, expect, it } from 'vite-plus/test';

import { isSameOrDescendantUrl, safeContainerUrl } from './urls';

describe('URL helpers (internals)', () => {
    it('safeContainerUrl', () => {
        expect(safeContainerUrl('local://users/alice')).toBe('local://users/');
        expect(safeContainerUrl('local://users/friends/')).toBe('local://users/');
        expect(safeContainerUrl('local://users/')).toBe('local://');
        expect(safeContainerUrl('local://users')).toBe('local://');
        expect(safeContainerUrl('local://')).toBe(null);
    });

    it('isSameOrDescendantUrl', () => {
        const containerUrl = 'https://example.com/movies/';
        const documentUrl = `${containerUrl}spirited-away`;

        expect(isSameOrDescendantUrl(containerUrl, containerUrl)).toBe(true);
        expect(isSameOrDescendantUrl(documentUrl, containerUrl)).toBe(true);
        expect(isSameOrDescendantUrl(documentUrl, documentUrl)).toBe(true);
        expect(isSameOrDescendantUrl(containerUrl, documentUrl)).toBe(false);
        expect(isSameOrDescendantUrl(`${documentUrl}-2`, documentUrl)).toBe(false);
        expect(isSameOrDescendantUrl('https://example.com/shows/', containerUrl)).toBe(false);
    });
});
