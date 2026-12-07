import { FakeServer } from '@noeldemartin/testing';
import { urlRoute } from '@noeldemartin/utils';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import MigrateLocalUrlsJob from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import type { MigrateLocalUrlsJobConfig } from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import { trackLocalChanges, tracksLocalChanges } from 'soukai-bis/models/local-changes';
import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it, vi } from 'vite-plus/test';

import Sync from './Sync';
import FakeSyncStorageProvider from './testing/FakeSyncStorageProvider';
import {
    connect,
    fakeSyncJob,
    postContainerUrls,
    properties,
    session,
    storage,
    typeIndexes,
    user,
} from './testing/helpers';

describe('SyncSession setup', () => {
    it('skips the migration when connecting without local models', async () => {
        // Act
        await connect();

        // Assert
        expect(properties.setupState).toBe('migrated');
        expect(storage.setupState).toBe('migrated');
        expect(Sync.setupCompleted).toBe(false);
    });

    it('restores saved setup completion when connecting', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });

        // Act
        await connect({
            models: [{ model: Post, registration: true }],
            storageProvider: new FakeSyncStorageProvider({ setupState: 'completed' }),
        });

        // Assert
        expect(properties.setupState).toBe('completed');
    });

    it('requires setup when connecting with local models', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });

        // Act
        await connect({ models: [{ model: Post, registration: true }] });

        // Assert
        expect(properties.setupState).toBeNull();
    });

    it('migrates local models to registered containers and runs initial sync', async () => {
        // Arrange
        const onRun = vi.fn();

        fakeSyncJob({ onRun });
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup();

        // Assert
        const posts = await Post.all();

        expect(properties.setupState).toBe('completed');
        expect(storage.setupState).toBe('completed');
        expect(onRun).toHaveBeenCalledOnce();
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
        expect(session.requireRemoteContainerUrl(Post)).toEqual('https://alice.example/blog/');
        expect(properties.containerUrls).toEqual({
            Post: postContainerUrls({
                default: 'https://alice.example/blog/',
                registered: ['https://alice.example/blog/'],
            }),
        });
        expect(posts.map((post) => post.title)).toEqual(['Offline']);
        expect(posts[0]?.url.startsWith('https://alice.example/blog/')).toBe(true);
    });

    it('tracks local changes when connecting without local models', async () => {
        // Act
        await connect({ models: [{ model: Post, registration: true }] });

        // Assert
        expect(tracksLocalChanges(Post)).toBe(true);
    });

    it('tracks local changes once setup is completed', async () => {
        // Arrange
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        const trackedBeforeSetup = tracksLocalChanges(Post);

        // Act
        await session.setup();

        // Assert
        expect(trackedBeforeSetup).toBe(false);
        expect(tracksLocalChanges(Post)).toBe(true);
    });

    it('migrates local models created without tracking local changes', async () => {
        // Arrange
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup();

        // Assert
        const posts = await Post.all();

        expect(posts[0]?.url.startsWith('https://alice.example/blog/')).toBe(true);
        expect(await requireLocalEngine().getDocumentsLocalChanges()).toEqual({
            [urlRoute(posts[0]?.requireUrl() ?? '')]: {
                resources: { [posts[0]?.requireUrl() ?? '']: { createdAt: expect.any(Date) } },
            },
        });
        expect(session.localChangesCount).toEqual(1);
    });

    it('migrates local models to custom containers', async () => {
        // Arrange
        fakeSyncJob({ failedRegistrations: [Post] });
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup({ containerUrls: { Post: 'https://alice.example/articles/' } });

        // Assert
        const posts = await Post.all();

        expect(Post.defaultContainerUrl).toEqual('https://alice.example/articles/');
        expect(properties.containerUrls?.Post?.default).toEqual('https://alice.example/articles/');
        expect(properties.containerUrls?.Post?.registered).toEqual(['https://alice.example/blog/']);
        expect(posts[0]?.url.startsWith('https://alice.example/articles/')).toBe(true);
    });

    it('passes migration options to the migration job', async () => {
        // Arrange
        let config!: MigrateLocalUrlsJobConfig;
        const localContainerUrl = Post.defaultContainerUrl;

        vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run').mockImplementation(
            async function (this: MigrateLocalUrlsJob) {
                config = (this as unknown as { config: MigrateLocalUrlsJobConfig }).config;
            },
        );

        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup({
            containerUrls: { Post: 'https://alice.example/articles/' },
            migrations: { 'local://drafts/': 'https://alice.example/drafts/' },
            prefixes: { 'https://schema.org/': 'http://schema.org/' },
        });

        // Assert
        expect(config).toEqual({
            migrations: {
                [localContainerUrl]: 'https://alice.example/articles/',
                'local://drafts/': 'https://alice.example/drafts/',
            },
            prefixes: { 'https://schema.org/': 'http://schema.org/' },
        });
    });

    it('skips migration and sync when setup is already completed', async () => {
        // Arrange
        const migrateRun = vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run');
        const onSyncRun = vi.fn();

        fakeSyncJob({ onRun: onSyncRun });
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });
        await session.setup();

        migrateRun.mockClear();
        onSyncRun.mockClear();

        // Act
        await session.setup();

        // Assert
        expect(migrateRun).not.toHaveBeenCalled();
        expect(onSyncRun).not.toHaveBeenCalled();
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
    });

    it('skips migration and runs sync when resuming setup after migration', async () => {
        // Arrange
        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw new Error('Sync failed');
            },
        });

        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });
        await session.setup();

        expect(properties.setupState).toBe('migrated');

        vi.restoreAllMocks();

        const migrateRun = vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run');
        const onSyncRun = vi.fn();

        fakeSyncJob({ onRun: onSyncRun });

        // Act
        await session.setup();

        // Assert
        expect(migrateRun).not.toHaveBeenCalled();
        expect(onSyncRun).toHaveBeenCalledOnce();
        expect(properties.setupState).toBe('completed');
        expect(storage.setupState).toBe('completed');
    });

    it('waits for running setups when disconnecting', async () => {
        // Arrange
        let disconnected!: Promise<void>;

        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: async () => {
                disconnected = session.disconnect();

                return { publicTypeIndexes: [], privateTypeIndexes: [] };
            },
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup();
        await disconnected;

        // Assert
        const posts = await Post.all();

        expect(session.connected).toBe(false);
        expect(Sync.setupState).toBeNull();
        expect(properties.setupState).toBeNull();
        expect(posts[0]?.url.startsWith('local://')).toBe(true);
    });

    it('does not complete setups when disconnecting during migrations', async () => {
        // Arrange
        let disconnected!: Promise<void>;

        vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run').mockImplementation(
            async () => void (disconnected = session.disconnect()),
        );

        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({ findTypeIndexes: typeIndexes(), models: [{ model: Post, registration: true }] });

        // Act
        await session.setup();
        await disconnected;

        // Assert
        expect(session.connected).toBe(false);
        expect(properties.setupState).toBeNull();
    });

    it('finds type indexes from the user profile by default', async () => {
        // Arrange
        const privateTypeIndexUrl = 'https://alice.example/settings/privateTypeIndex';

        FakeServer.respond(
            privateTypeIndexUrl,
            `
                @prefix solid: <http://www.w3.org/ns/solid/terms#> .

                <> a solid:TypeIndex .

                <#posts>
                    a solid:TypeRegistration ;
                    solid:forClass <${Post.getRDFClasses()[0]}> ;
                    solid:instanceContainer <https://alice.example/blog/> .
            `,
        );

        fakeSyncJob();
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            user: { ...user, privateTypeIndexUrls: [privateTypeIndexUrl] },
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup();

        // Assert
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
        expect(properties.containerUrls?.Post?.registered).toEqual(['https://alice.example/blog/']);
    });

    it('migrates local models to the registration path when they are not registered', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes(),
            models: [{ model: Post, registration: { path: '/articles/' } }],
        });

        // Act
        await session.setup();

        // Assert
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/articles/');
        expect(properties.containerUrls).toEqual({
            Post: postContainerUrls({ default: 'https://alice.example/articles/' }),
        });
    });

    it('returns default setup container urls from type indexes', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        const containerUrls = await session.getDefaultSetupContainerUrls();

        // Assert
        expect(containerUrls).toEqual({ Post: 'https://alice.example/blog/' });
    });

    it('returns default setup container urls using registration path when not registered', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes(),
            models: [{ model: Post, registration: { path: '/articles/' } }],
        });

        // Act
        const containerUrls = await session.getDefaultSetupContainerUrls();

        // Assert
        expect(containerUrls).toEqual({ Post: 'https://alice.example/articles/' });
    });

    it('returns empty default setup container urls when disconnected', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });
        await session.disconnect();

        // Act
        const containerUrls = await session.getDefaultSetupContainerUrls();

        // Assert
        expect(containerUrls).toEqual({});
    });

    it('returns empty default setup container urls without fetching type indexes after migration', async () => {
        // Arrange
        const findTypeIndexes = vi.fn(typeIndexes([[Post, 'https://alice.example/blog/']]));

        await connect({
            findTypeIndexes,
            models: [{ model: Post, registration: true }],
        });

        // Act
        const containerUrls = await session.getDefaultSetupContainerUrls();

        // Assert
        expect(containerUrls).toEqual({});
        expect(findTypeIndexes).not.toHaveBeenCalled();
    });
});
