import { describe, expect, it, vi } from 'vite-plus/test';

import InMemoryIDBStore from './InMemoryIDBStore';

describe('InMemoryIDBStore', () => {
    it('updates other stores', async () => {
        // Arrange
        const key: [string, string] = ['User', 'https://alice.example.org#me'];
        const mainStore = new InMemoryIDBStore('computedAttributes');
        const workerStore = new InMemoryIDBStore('computedAttributes');

        await mainStore.set(key, { model: 'User', url: 'https://alice.example.org#me', name: 'Alice' });
        await expect(workerStore.get(key)).resolves.toEqual(expect.objectContaining({ name: 'Alice' }));

        // Act
        await mainStore.set(key, { model: 'User', url: 'https://alice.example.org#me', name: 'Alicia' });

        // Assert
        await vi.waitFor(() =>
            expect(workerStore.get(key)).resolves.toEqual(expect.objectContaining({ name: 'Alicia' })),
        );
    });

    it('removes deleted entries from other stores', async () => {
        // Arrange
        const key: [string, string] = ['User', 'https://alice.example.org#me'];
        const mainStore = new InMemoryIDBStore('computedAttributes');
        const workerStore = new InMemoryIDBStore('computedAttributes');

        await mainStore.set(key, { model: 'User', url: 'https://alice.example.org#me', name: 'Alice' });
        await expect(workerStore.get(key)).resolves.toBeDefined();

        // Act
        await mainStore.batch({ delete: [key] });

        // Assert
        await vi.waitFor(() => expect(workerStore.get(key)).resolves.toBeUndefined());
    });

    it('applies batched sets and deletes across stores', async () => {
        // Arrange
        const updatedKey: [string, string] = ['User', 'https://alice.example.org#me'];
        const deletedKey: [string, string] = ['User', 'https://bob.example.org#me'];
        const mainStore = new InMemoryIDBStore('computedAttributes');
        const workerStore = new InMemoryIDBStore('computedAttributes');

        await mainStore.set(updatedKey, { model: 'User', url: 'https://alice.example.org#me', a: 1, b: 2 });
        await mainStore.set(deletedKey, { model: 'User', url: 'https://bob.example.org#me', a: 1 });
        await expect(workerStore.get(updatedKey)).resolves.toBeDefined();
        await expect(workerStore.get(deletedKey)).resolves.toBeDefined();

        // Act
        await mainStore.batch({
            set: [[updatedKey, { model: 'User', url: 'https://alice.example.org#me', b: 2 }]],
            delete: [deletedKey],
        });

        // Assert
        await vi.waitFor(async () => {
            expect(await workerStore.get(updatedKey)).toEqual({
                model: 'User',
                url: 'https://alice.example.org#me',
                b: 2,
            });
            expect(await workerStore.get(deletedKey)).toBeUndefined();
        });
    });
});
