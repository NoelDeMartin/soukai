import { FakeServer } from '@noeldemartin/testing';
import { urlRoute } from '@noeldemartin/utils';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import MigrateLocalUrlsJob from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import type { MigrateLocalUrlsJobConfig } from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import { trackLocalChanges, tracksLocalChanges } from 'soukai-bis/models/local-changes';
import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it, vi } from 'vite-plus/test';

import Sync from './Sync';
import { SyncSetupStatuses } from './SyncSession';
import FakeSyncStorageProvider from './testing/FakeSyncStorageProvider';
import { connect, fakeSyncJob, postContainerUrls, state, session, storage, typeIndexes, user } from './testing/helpers';

describe('SyncSession setup', () => {
    it('skips the migration when connecting without local models', async () => {
        // Act
        await connect();

        // Assert
        expect(state.setupPhase).toBe('migrated');
        expect(storage.setupPhase).toBe('migrated');
        expect(Sync.setupCompleted).toBe(false);
    });

    it('restores saved setup completion when connecting', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });

        // Act
        await connect({
            models: [{ model: Post, registration: true }],
            storageProvider: new FakeSyncStorageProvider({ setupPhase: 'completed' }),
        });

        // Assert
        expect(state.setupPhase).toBe('completed');
    });

    it('requires setup when connecting with local models', async () => {
        // Arrange
        trackLocalChanges(Post);
        await Post.create({ title: 'Offline' });

        // Act
        await connect({ models: [{ model: Post, registration: true }] });

        // Assert
        expect(state.setupPhase).toBeNull();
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

        expect(state.setupPhase).toBe('completed');
        expect(storage.setupPhase).toBe('completed');
        expect(onRun).toHaveBeenCalledOnce();
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
        expect(session.requireRemoteContainerUrl(Post)).toEqual('https://alice.example/blog/');
        expect(state.containerUrls).toEqual({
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
        fakeSyncJob();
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
        fakeSyncJob();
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

    it('does not count local changes for every migrated document', async () => {
        // Arrange
        fakeSyncJob();

        for (let index = 0; index < 10; index++) {
            await Post.create({ title: `Offline ${index}` });
        }

        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        const getDocumentsLocalChanges = vi.spyOn(requireLocalEngine(), 'getDocumentsLocalChanges');

        // Act
        await session.setup();

        // Assert
        expect(getDocumentsLocalChanges.mock.calls.length).toBeLessThan(10);
        expect(session.localChangesCount).toBeGreaterThan(0);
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
        expect(state.containerUrls?.Post?.default).toEqual('https://alice.example/articles/');
        expect(state.containerUrls?.Post?.registered).toEqual(['https://alice.example/blog/']);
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

        expect(state.setupPhase).toBe('migrated');

        vi.restoreAllMocks();

        const migrateRun = vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run');
        const onSyncRun = vi.fn();

        fakeSyncJob({ onRun: onSyncRun });

        // Act
        await session.setup();

        // Assert
        expect(migrateRun).not.toHaveBeenCalled();
        expect(onSyncRun).toHaveBeenCalledOnce();
        expect(state.setupPhase).toBe('completed');
        expect(storage.setupPhase).toBe('completed');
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
        expect(Sync.setupPhase).toBe('started');
        expect(state.setupPhase).toBe('started');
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
        expect(state.setupPhase).toBe('started');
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
        expect(state.containerUrls?.Post?.registered).toEqual(['https://alice.example/blog/']);
    });

    it('migrates local models to the registration path when they are not registered', async () => {
        // Arrange
        fakeSyncJob();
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
        expect(state.containerUrls).toEqual({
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

    it('normalizes and persists setup container urls', async () => {
        // Arrange
        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw new Error('Sync failed');
            },
        });
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes(),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup({ containerUrls: { Post: '  https://alice.example/articles  ', Empty: '   ' } });

        // Assert
        expect(Sync.setupOngoing).toBe(true);
        expect(Sync.setupContainerUrls).toEqual({ Post: 'https://alice.example/articles/' });
        expect(storage.setupContainerUrls).toEqual({ Post: 'https://alice.example/articles/' });
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/articles/');
    });

    it('pauses and resumes setup', async () => {
        // Arrange
        const onRun = vi.fn();

        fakeSyncJob({ onRun });

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'migrated',
            models: [{ model: Post, registration: true }],
        });

        // Act - pause
        await Sync.pauseSetup();
        await session.synchronize();
        await session.resumeSetup();

        // Assert - paused
        expect(Sync.setupPaused).toBe(true);
        expect(storage.setupPaused).toBe(true);
        expect(onRun).not.toHaveBeenCalled();

        // Act - explicit setup clears pause
        await session.setup();

        // Assert - completed
        expect(Sync.setupPaused).toBe(false);
        expect(Sync.setupCompleted).toBe(true);
        expect(onRun).toHaveBeenCalledOnce();
    });

    it('resumes setup automatically on connect and when coming back online', async () => {
        // Arrange
        const onRun = vi.fn();
        let onlineListener: ((online: boolean) => unknown) | undefined;

        fakeSyncJob({ onRun });

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'migrated',
            resumeSetupOnConnect: true,
            networkConnectionManager: {
                isOnline: () => false,
                listen: (listener) => {
                    onlineListener = listener;

                    return () => {};
                },
            },
            models: [{ model: Post, registration: true }],
        });

        expect(onRun).not.toHaveBeenCalled();

        // Act
        onlineListener?.(true);

        await vi.waitFor(() => expect(Sync.setupCompleted).toBe(true));

        // Assert
        expect(onRun).toHaveBeenCalledOnce();
    });

    it('tracks setup errors and rejects setup calls', async () => {
        // Arrange
        const migrationError = new Error('Migration failed');

        vi.spyOn(MigrateLocalUrlsJob.prototype as unknown as { run(): Promise<void> }, 'run').mockImplementationOnce(
            function (this: MigrateLocalUrlsJob) {
                this.completed.catch(() => null);

                return Promise.reject(migrationError);
            },
        );

        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes(),
            models: [{ model: Post, registration: true }],
        });

        // Act & Assert
        await expect(session.setup()).rejects.toThrow(migrationError);
        expect(Sync.setupRunning).toBe(false);
        expect(Sync.setupError).toBe(migrationError);
        expect(state.setupError).toBe(migrationError);
    });

    it('resets setupRunning when persisting setup start fails', async () => {
        // Arrange
        const storageError = new Error('Storage failed');

        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes(),
            models: [{ model: Post, registration: true }],
        });

        vi.spyOn(storage, 'setState').mockRejectedValueOnce(storageError);

        // Act & Assert
        await expect(session.setup()).rejects.toThrow(storageError);
        expect(Sync.setupRunning).toBe(false);
        expect(state.setupRunning).toBe(false);
        expect(Sync.setupError).toBe(storageError);
        expect(state.setupError).toBe(storageError);
    });

    it('records setupError when the first sync fails and clears it once setup completes', async () => {
        // Arrange
        const syncError = new Error('Initial sync failed');

        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw syncError;
            },
        });

        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.setup();

        // Assert - failed first sync
        expect(Sync.setupPhase).toBe('migrated');
        expect(Sync.setupRunning).toBe(false);
        expect(Sync.setupError).toBe(syncError);
        expect(state.setupError).toBe(syncError);

        // Act - retry succeeds
        vi.restoreAllMocks();
        fakeSyncJob();

        await session.setup();

        // Assert - cleared
        expect(Sync.setupPhase).toBe('completed');
        expect(Sync.setupError).toBeNull();
        expect(state.setupError).toBeNull();
    });

    it('derives setupStatus across setup lifecycle states', async () => {
        // Act - Pending
        await Post.create({ title: 'Offline' });
        await connect({
            findTypeIndexes: typeIndexes([[Post, 'https://alice.example/blog/']]),
            models: [{ model: Post, registration: true }],
        });

        // Assert - Pending
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Pending);
        expect(session.setupStatus).toBe(SyncSetupStatuses.Pending);

        // Act - Failed
        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw new Error('Initial sync failed');
            },
        });
        await session.setup();

        // Assert - Failed
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Failed);

        // Act - Offline
        session.setOnline(false);

        // Assert - Offline
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Offline);

        // Act - Paused
        await Sync.pauseSetup();

        // Assert - Paused
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Paused);

        // Act - Disconnected
        await session.disconnect();

        // Assert - Disconnected
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Disconnected);

        // Act - Completed
        vi.restoreAllMocks();
        fakeSyncJob();

        await connect({
            setupPhase: 'migrated',
            setupPaused: true,
            containerUrls: { Post: postContainerUrls() },
            models: [{ model: Post, registration: true }],
        });
        await session.setup();

        // Assert - Completed
        expect(Sync.setupStatus).toBe(SyncSetupStatuses.Completed);
    });
});
