import { fakeDocumentUrl } from '@noeldemartin/testing';
import { describe, expect, it } from 'vite-plus/test';

import DeleteOperation from './DeleteOperation';
import { sortedOperations, supersedesOperation } from './helpers';
import RestoreOperation from './RestoreOperation';

describe('CRDT helpers', () => {
    it('sorts operations with the same date by IRI code points', () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const date = new Date('2026-07-12T00:00:00.000Z');
        const resourceUrl = `${documentUrl}#it`;

        // U+FF01 sorts before U+1F35C by code point, but after it by UTF-16 code units.
        const fullwidth = new DeleteOperation({ url: `${documentUrl}#op-！`, resourceUrl, date });
        const emoji = new RestoreOperation({ url: `${documentUrl}#op-🍜`, resourceUrl, date });
        const plain = new RestoreOperation({ url: `${documentUrl}#op-a`, resourceUrl, date });

        // Act
        const sorted = sortedOperations([emoji, fullwidth, plain]);

        // Assert
        expect(sorted).toEqual([plain, fullwidth, emoji]);
        expect(supersedesOperation(emoji, fullwidth)).toBe(true);
        expect(supersedesOperation(fullwidth, emoji)).toBe(false);
    });

    it('sorts operations by date before IRI', () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const resourceUrl = `${documentUrl}#it`;
        const older = new DeleteOperation({
            url: `${documentUrl}#op-z`,
            resourceUrl,
            date: new Date('2026-07-12T00:00:00.000Z'),
        });
        const newer = new RestoreOperation({
            url: `${documentUrl}#op-a`,
            resourceUrl,
            date: new Date('2026-07-12T00:00:00.001Z'),
        });

        // Act
        const sorted = sortedOperations([newer, older]);

        // Assert
        expect(sorted).toEqual([older, newer]);
        expect(supersedesOperation(newer, older)).toBe(true);
    });
});
