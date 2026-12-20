import { InMemoryStorageService, Storage } from '@noeldemartin/utils';
import Sync from 'soukai-bis/sync/Sync';
import Post from 'soukai-bis/testing/stubs/Post';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import LocalStorageSyncStorageProvider from './LocalStorageSyncStorageProvider';

describe('LocalStorageSyncStorageProvider', () => {
    let storage: InMemoryStorageService;

    beforeEach(() => {
        storage = Storage.setInstance(new InMemoryStorageService()) as InMemoryStorageService;
    });

    it('returns defaults when empty', () => {
        // Arrange
        const provider = new LocalStorageSyncStorageProvider();

        // Assert
        expect(provider.getState()).toEqual({
            setupPhase: null,
            setupPaused: false,
            setupContainerUrls: null,
            containerUrls: {},
            sources: [],
        });
    });

    it('persists state', () => {
        // Arrange
        const containerUrls = {
            Post: { default: 'https://alice.example/posts/', registered: [], unlisted: [], instances: [] },
        };
        const setupContainerUrls = { Post: 'https://alice.example/my-posts/' };
        const provider = new LocalStorageSyncStorageProvider();

        // Act
        provider.setState({
            setupPhase: 'migrated',
            setupPaused: true,
            setupContainerUrls,
            containerUrls,
            sources: [{ containerUrl: 'https://bob.example/posts/', models: [Post] }],
        });

        // Assert
        const restoredProvider = new LocalStorageSyncStorageProvider();

        expect([...storage.items.keys()].sort()).toEqual([
            'soukai-sync:containerUrls',
            'soukai-sync:setupContainerUrls',
            'soukai-sync:setupPaused',
            'soukai-sync:setupPhase',
            'soukai-sync:sources',
        ]);
        expect(restoredProvider.getState()).toEqual({
            setupPhase: 'migrated',
            setupPaused: true,
            setupContainerUrls,
            containerUrls,
            sources: [{ containerUrl: 'https://bob.example/posts/', models: [Post] }],
        });
    });

    it('leaves omitted keys unchanged and clears nullable keys with null', () => {
        // Arrange
        const provider = new LocalStorageSyncStorageProvider();

        provider.setState({
            setupPhase: 'started',
            setupPaused: true,
            setupContainerUrls: { Post: 'https://alice.example/posts/' },
        });

        // Act
        provider.setState({ setupPhase: null, setupContainerUrls: null });

        // Assert
        expect(provider.getState()).toMatchObject({
            setupPhase: null,
            setupPaused: true,
            setupContainerUrls: null,
        });
    });

    it('uses custom namespaces', () => {
        // Arrange
        const provider = new LocalStorageSyncStorageProvider({ namespace: 'my-app' });

        // Act
        provider.setState({ setupPhase: 'completed' });

        // Assert
        expect([...storage.items.keys()]).toEqual(['my-app:setupPhase']);
        expect(new LocalStorageSyncStorageProvider().getState().setupPhase).toBeNull();
    });

    it('ignores corrupted state', () => {
        // Arrange
        storage.items.set('soukai-sync:setupPhase', '{not json');

        const provider = new LocalStorageSyncStorageProvider();

        // Assert
        expect(provider.getState().setupPhase).toBeNull();
    });

    it('ignores state with unexpected shapes', () => {
        // Arrange
        const provider = new LocalStorageSyncStorageProvider();

        Storage.set('soukai-sync:setupPhase', 'yes');
        Storage.set('soukai-sync:setupPaused', 'yes');
        Storage.set('soukai-sync:setupContainerUrls', 'yes');
        Storage.set('soukai-sync:containerUrls', null);

        // Assert
        expect(provider.getState()).toEqual({
            setupPhase: null,
            setupPaused: false,
            setupContainerUrls: null,
            containerUrls: {},
            sources: [],
        });
    });

    it('ignores sources with unexpected shapes', () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const provider = new LocalStorageSyncStorageProvider();

        // Act
        Storage.set('soukai-sync:sources', {});

        const objectSources = provider.getState().sources;

        Storage.set('soukai-sync:sources', [null]);

        const nullSources = provider.getState().sources;

        // Assert
        expect(objectSources).toEqual([]);
        expect(nullSources).toEqual([]);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith('Ignoring source undefined', expect.any(Error));
    });

    it('ignores sources with models that are not booted', () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        Storage.set('soukai-sync:sources', [
            { containerUrl: 'https://bob.example/posts/', modelNames: ['Post'] },
            { containerUrl: 'https://bob.example/other/', modelNames: ['Unknown'] },
        ]);

        const provider = new LocalStorageSyncStorageProvider();

        // Act
        const { sources } = provider.getState();

        // Assert
        expect(sources).toEqual([{ containerUrl: 'https://bob.example/posts/', models: [Post] }]);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith('Ignoring source https://bob.example/other/', expect.any(Error));
    });

    it('boots sync', async () => {
        // Arrange
        const provider = new LocalStorageSyncStorageProvider();

        provider.setState({
            setupPhase: 'completed',
            sources: [{ containerUrl: 'https://bob.example/posts/', models: [Post] }],
        });

        // Act
        await Sync.boot({ storageProvider: provider, models: [{ model: Post, registration: true }] });

        // Assert
        expect(Sync.setupCompleted).toBe(true);
        expect(Sync.sources).toEqual([{ containerUrl: 'https://bob.example/posts/', models: [Post] }]);
    });
});
