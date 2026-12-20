import { after } from '@noeldemartin/utils';
import type { ListenersManager } from '@noeldemartin/utils';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import { SyncFailuresError } from 'soukai-bis/errors';
import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type SyncJob from 'soukai-bis/jobs/sync/SyncJob';
import type {
    ResourceConflict,
    FileConflict,
    SyncApplicationModel,
    SyncJobConfig,
    SyncJobListener,
} from 'soukai-bis/jobs/sync/SyncJob';
import { tracksLocalChanges } from 'soukai-bis/models/local-changes';
import Post from 'soukai-bis/testing/stubs/Post';
import PostsCollection from 'soukai-bis/testing/stubs/PostsCollection';
import { describe, expect, expectTypeOf, it, vi } from 'vite-plus/test';

import { emptySyncFailures } from './concerns/failures';
import Sync from './Sync';
import { SyncStatuses } from './SyncSession';
import type { ModelContainerUrls, SyncSessionConfig } from './SyncSession';
import FakeSyncStorageProvider from './testing/FakeSyncStorageProvider';
import FakeUserProfileManager from './testing/FakeUserProfileManager';
import { connect, fakeSyncJob, postContainerUrls, session, state, storage, user } from './testing/helpers';

describe('SyncSession', () => {
    it('passes synced models, type index creation and conflict resolvers to sync jobs', async () => {
        // Arrange
        let config!: SyncJobConfig;
        const profileManager = new FakeUserProfileManager();
        const resolveConflict = vi.fn();

        fakeSyncJob({ onRun: (job) => (config = (job as unknown as { config: SyncJobConfig }).config) });

        await connect({
            profileManager,
            resolveConflict,
            models: [
                { model: Post, registration: { public: true } },
                { model: PostsCollection, registration: { mode: 'instance' } },
            ],
        });

        // Act
        await session.synchronize();

        // Assert
        const deletionConflict = { url: 'https://alice.example/posts/1' } as unknown as ResourceConflict;
        const fileConflict = { url: 'https://alice.example/posts/image.png' } as unknown as FileConflict;

        await config.resolveConflict?.(deletionConflict);
        await config.resolveConflict?.(fileConflict);
        await config.createPublicTypeIndex?.();
        await config.createPrivateTypeIndex?.();

        expect(config).toMatchObject({
            userProfile: user,
            applicationModels: [
                { model: Post, registration: { public: true } },
                { model: PostsCollection, registration: { mode: 'instance' } },
            ],
        });
        expect(resolveConflict).toHaveBeenCalledWith(deletionConflict);
        expect(resolveConflict).toHaveBeenCalledWith(fileConflict);
        expect(profileManager.createPublicTypeIndex).toHaveBeenCalledOnce();
        expect(profileManager.createPrivateTypeIndex).toHaveBeenCalledOnce();
    });

    it('passes max errors to sync jobs', async () => {
        // Arrange
        let config!: SyncJobConfig;

        fakeSyncJob({ onRun: (job) => (config = (job as unknown as { config: SyncJobConfig }).config) });

        await connect({ maxErrors: 20, maxExternalErrors: 30 });

        // Act
        await session.synchronize();

        // Assert
        expect(config.maxErrors).toBe(20);
        expect(config.maxExternalErrors).toBe(30);
    });

    it('notifies profile managers when profiles are updated', async () => {
        // Arrange
        const profileManager = new FakeUserProfileManager();

        fakeSyncJob({ updatedProfile: user });

        await connect({ profileManager });

        // Act
        await session.synchronize();

        // Assert
        expect(profileManager.onProfileUpdated).toHaveBeenCalledWith(user);
    });

    it('uses the user profile when the profile manager is missing', async () => {
        // Arrange
        let config!: SyncJobConfig;
        const profile = { ...user, name: 'Alice' };

        fakeSyncJob({ onRun: (job) => (config = (job as unknown as { config: SyncJobConfig }).config) });

        await connect({ user: profile });

        // Act
        await session.synchronize();

        // Assert
        expect(config.userProfile).toBe(profile);
    });

    it('requires a user or a profile manager at the type level', () => {
        expectTypeOf<{ user: typeof user }>().toExtend<SyncSessionConfig>();
        expectTypeOf<{ profileManager: FakeUserProfileManager }>().toExtend<SyncSessionConfig>();
        expectTypeOf<{ autoPush: true }>().not.toExtend<SyncSessionConfig>();
        expectTypeOf<{
            user: typeof user;
            profileManager: FakeUserProfileManager;
        }>().not.toExtend<SyncSessionConfig>();
    });

    it('reports sync errors', async () => {
        // Arrange
        const error = new Error('Sync failed');
        const onSyncFailed = vi.fn();

        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw error;
            },
        });

        await connect({ onSyncFailed });

        // Act
        await session.synchronize();

        // Assert
        expect(onSyncFailed).toHaveBeenCalledWith(error);
        expect(state.error).toBe(error);
        expect(session.syncing).toBe(false);
    });

    it('tracks failed documents and files', async () => {
        // Arrange
        const documentUrl = 'https://alice.example/posts/1';
        const firstDocumentEvent = { url: documentUrl, error: new Error('First document error'), isExternal: false };
        const secondDocumentEvent = { url: documentUrl, error: new Error('Second document error'), isExternal: false };
        const fileEvent = {
            url: 'https://alice.example/posts/image.png',
            error: new Error('File error'),
            isExternal: false,
        };
        const externalDocumentEvent = { url: 'https://bob.example/posts/1', error: new Error(), isExternal: true };
        const externalFileEvent = { url: 'https://bob.example/posts/image.png', error: new Error(), isExternal: true };
        const onDocumentFailed = vi.fn();
        const onFileFailed = vi.fn();

        fakeSyncJob({
            failedDocuments: [firstDocumentEvent, secondDocumentEvent, externalDocumentEvent],
            failedFiles: [fileEvent, externalFileEvent],
        });

        await connect({ onDocumentFailed, onFileFailed });

        // Act
        await session.synchronize();

        // Assert
        expect(onDocumentFailed).toHaveBeenCalledTimes(3);
        expect(onDocumentFailed).toHaveBeenCalledWith(firstDocumentEvent);
        expect(onDocumentFailed).toHaveBeenCalledWith(secondDocumentEvent);
        expect(onDocumentFailed).toHaveBeenCalledWith(externalDocumentEvent);
        expect(onFileFailed).toHaveBeenCalledWith(fileEvent);
        expect(onFileFailed).toHaveBeenCalledWith(externalFileEvent);
        expect(state.failedDocuments).toEqual({
            [documentUrl]: [firstDocumentEvent.error, secondDocumentEvent.error],
            [externalDocumentEvent.url]: [externalDocumentEvent.error],
        });
        expect(state.failedFiles).toEqual({
            [fileEvent.url]: [fileEvent.error],
            [externalFileEvent.url]: [externalFileEvent.error],
        });
        expect(session.failedDocuments).toBe(state.failedDocuments);
        expect(session.failedFiles).toBe(state.failedFiles);
    });

    it('clears failed documents and files when syncing again', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        fakeAllSyncFailures();

        await connect();
        await session.synchronize();

        fakeSyncJob();

        // Act
        await session.synchronize();

        // Assert
        expect(state).toMatchObject(emptySyncFailures());
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('Failed syncing document https://alice.example/posts/1', expect.any(Error));
        expect(warn).toHaveBeenCalledWith(
            'Failed syncing file https://alice.example/posts/image.png',
            expect.any(Error),
        );
    });

    it('clears failed documents and files between jobs', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let runs = 0;

        fakeSyncJob({
            onRun: async (job) => {
                const listeners = (job as unknown as { _listeners: ListenersManager<SyncJobListener> })._listeners;

                runs++;

                if (runs > 1) {
                    return;
                }

                await Post.create({ title: 'During sync' });
                await listeners.emit('onDocumentFailed', {
                    url: 'https://alice.example/posts/1',
                    error: new Error(),
                    isExternal: false,
                });
                await listeners.emit('onFileFailed', {
                    url: 'https://alice.example/posts/1.png',
                    error: new Error(),
                    isExternal: false,
                });
            },
        });

        await connect({ containerUrls: { Post: postContainerUrls() }, models: [{ model: Post, registration: true }] });

        // Act
        await session.synchronize();

        // Assert
        expect(runs).toBe(2);
        expect(state).toMatchObject(emptySyncFailures());
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('Failed syncing document https://alice.example/posts/1', expect.any(Error));
        expect(warn).toHaveBeenCalledWith('Failed syncing file https://alice.example/posts/1.png', expect.any(Error));
    });

    it('clears failed documents and files when disconnecting', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        fakeAllSyncFailures();

        await connect();
        await session.synchronize();

        // Act
        await session.disconnect();

        // Assert
        expect(state).toMatchObject(emptySyncFailures());
        expect(session.failedDocuments).toEqual({});
        expect(session.failedFiles).toEqual({});
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('Failed syncing document https://alice.example/posts/1', expect.any(Error));
        expect(warn).toHaveBeenCalledWith(
            'Failed syncing file https://alice.example/posts/image.png',
            expect.any(Error),
        );
    });

    it('completes the setup once the first sync succeeds', async () => {
        // Arrange
        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                throw new Error('Sync failed');
            },
        });

        await connect();
        await session.synchronize();

        const phaseAfterFailure = Sync.setupPhase;

        vi.restoreAllMocks();
        fakeSyncJob();

        // Act
        await session.synchronize();

        // Assert
        expect(phaseAfterFailure).toBe('migrated');
        expect(Sync.setupCompleted).toBe(true);
        expect(storage.setupPhase).toBe('completed');
        expect(state.setupPhase).toBe('completed');
    });

    it('keeps the offline status when syncs fail', async () => {
        // Arrange
        fakeSyncJob({
            onRun: (job) => {
                job.completed.catch(() => null);

                session.setOnline(false);

                throw new Error('Network error');
            },
        });

        await connect();

        // Act
        await session.synchronize();

        // Assert
        expect(session.online).toBe(false);
        expect(state.online).toBe(false);
    });

    it('uses the navigator online status by default', async () => {
        // Arrange
        vi.stubGlobal('navigator', { onLine: false });

        // Act
        await connect({ networkConnectionManager: undefined });

        // Assert
        expect(session.online).toBe(false);
    });

    it('is online by default without a navigator', async () => {
        // Arrange
        vi.stubGlobal('navigator', undefined);

        // Act
        await connect({ networkConnectionManager: undefined });

        // Assert
        expect(session.online).toBe(true);
    });

    it('updates the online status', async () => {
        // Arrange
        const onRun = vi.fn();
        const onUpdated = vi.fn();

        fakeSyncJob({ onRun });

        await connect({ onUpdated });

        // Act
        session.setOnline(false);

        await session.synchronize();

        // Assert
        expect(session.online).toBe(false);
        expect(session.status).toBe(SyncStatuses.Offline);
        expect(onUpdated).toHaveBeenLastCalledWith({ online: false, status: SyncStatuses.Offline });
        expect(onRun).not.toHaveBeenCalled();
    });

    it('copies the config when connecting', async () => {
        // Arrange
        const source = { containerUrl: 'https://bob.example/posts/', models: [Post] };
        const config = {
            models: [{ model: Post, registration: true }] as SyncApplicationModel[],
            containerUrls: { Post: postContainerUrls() } as Record<string, ModelContainerUrls>,
            sources: [] as SyncSource[],
        };

        await connect(config);

        // Act
        config.models.push({ model: PostsCollection, registration: true });
        config.containerUrls.PostsCollection = postContainerUrls();
        config.sources.push(source);

        // Assert
        expect(session.requireRemoteContainerUrl(Post)).toEqual('https://alice.example/posts/');
        expect(() => session.requireRemoteContainerUrl(PostsCollection)).toThrow(/Failed resolving/);
        expect(Sync.containerUrls).toEqual({ Post: postContainerUrls() });
        expect(Sync.sources).toEqual([]);
        expect(Sync.hasSource(source)).toBe(false);
    });

    it('reads the latest user profile', async () => {
        // Arrange
        let config: SyncJobConfig | null = null;
        const profileManager = new FakeUserProfileManager();
        const updatedUser = { ...user, name: 'Alice' };

        fakeSyncJob({ onRun: (job) => (config = (job as unknown as { config: SyncJobConfig }).config) });

        await connect({ profileManager });

        // Act
        profileManager.profile = updatedUser;

        await session.synchronize();

        // Assert
        expect(config).toMatchObject({ userProfile: updatedUser });
    });

    it('updates auto push', async () => {
        // Arrange
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'completed',
            autoPush: false,
            models: [{ model: Post, registration: true }],
        });

        const synchronize = vi.spyOn(session, 'synchronize');

        vi.useFakeTimers();

        // Act
        session.setAutoPush(true);

        await Post.create({ title: 'Hello' });
        await session.refreshLocalChanges();
        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('cancels pending pushes when disabling auto push', async () => {
        // Arrange
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'completed',
            autoPush: true,
            models: [{ model: Post, registration: true }],
        });

        const synchronize = vi.spyOn(session, 'synchronize');

        vi.useFakeTimers();

        await Post.create({ title: 'Hello' });
        await session.refreshLocalChanges();

        // Act
        session.setAutoPush(false);

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
    });

    it('stays inert after disconnecting', async () => {
        // Arrange
        const onUpdated = vi.fn();
        const onContainersUpdated = vi.fn();

        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            autoPush: true,
            onUpdated,
            onContainersUpdated,
            models: [{ model: Post, registration: true }],
        });

        const synchronize = vi.spyOn(session, 'synchronize');

        await session.disconnect();

        onUpdated.mockClear();
        onContainersUpdated.mockClear();

        // Act
        session.setOnline(true);
        await new Post({ title: 'Elsewhere' }).save({ containerUrl: 'https://alice.example/blog/' });
        await session.refreshLocalChanges();
        await session.synchronize();

        // Assert
        expect(onUpdated).not.toHaveBeenCalled();
        expect(onContainersUpdated).not.toHaveBeenCalled();
        expect(synchronize).toHaveBeenCalledOnce();
        expect(Sync.session).toBeNull();
    });

    it('resets state when disconnecting', async () => {
        // Arrange
        const localContainerUrl = Post.defaultContainerUrl;
        const source = { containerUrl: 'https://bob.example/posts/', models: [Post] };
        const storageProvider = new FakeSyncStorageProvider({
            setupPhase: 'completed',
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/blog/' }) },
            sources: [source],
        });

        const onContainersUpdated = vi.fn();

        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        const remoteContainerUrl = Post.defaultContainerUrl;

        Sync.listeners.add({ onContainersUpdated });

        // Act
        await session.disconnect({ reset: true });

        // Assert
        expect(onContainersUpdated).toHaveBeenCalledWith(Post, [localContainerUrl]);
        expect(tracksLocalChanges(Post)).toBe(false);
        expect(remoteContainerUrl).toEqual('https://alice.example/blog/');
        expect(Post.defaultContainerUrl).toEqual(localContainerUrl);
        expect(Sync.setupPhase).toBeNull();
        expect(Sync.containerUrls).toEqual({});
        expect(Sync.sources).toEqual([]);
        expect(storageProvider.setupPhase).toBeNull();
        expect(storageProvider.containerUrls).toEqual({});
        expect(storageProvider.sources).toEqual([]);
    });

    it('does not reset state from stale sessions', async () => {
        // Arrange
        const storageProvider = new FakeSyncStorageProvider({
            setupPhase: 'completed',
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/blog/' }) },
        });

        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        const staleSession = session;

        await staleSession.disconnect();
        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        // Act
        await staleSession.disconnect({ reset: true });

        // Assert
        expect(Sync.session).toBe(session);
        expect(Sync.setupCompleted).toBe(true);
        expect(storageProvider.setupPhase).toBe('completed');
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
    });

    it('does not reset state from stale sessions after newer sessions disconnect', async () => {
        // Arrange
        const storageProvider = new FakeSyncStorageProvider({
            setupPhase: 'completed',
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/blog/' }) },
        });

        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        const staleSession = session;

        await staleSession.disconnect();
        await connect({ storageProvider, models: [{ model: Post, registration: true }] });
        await session.disconnect();

        // Act
        await staleSession.disconnect({ reset: true });

        // Assert
        expect(Sync.session).toBeNull();
        expect(Sync.setupCompleted).toBe(true);
        expect(storageProvider.setupPhase).toBe('completed');
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
    });

    it('resets state before ending sessions', async () => {
        // Arrange
        let setupCompletedWhenEnded: boolean | null = null;
        const storageProvider = new FakeSyncStorageProvider({ setupPhase: 'completed' });

        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        Sync.listeners.add({ onSessionEnded: () => (setupCompletedWhenEnded = Sync.setupCompleted) });

        // Act
        await session.disconnect({ reset: true });

        // Assert
        expect(setupCompletedWhenEnded).toBe(false);
    });

    it('keeps state when disconnecting', async () => {
        // Arrange
        const storageProvider = new FakeSyncStorageProvider({
            setupPhase: 'completed',
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/blog/' }) },
        });

        await connect({ storageProvider, models: [{ model: Post, registration: true }] });

        // Act
        await session.disconnect();

        // Assert
        expect(Post.defaultContainerUrl).toEqual('https://alice.example/blog/');
        expect(Sync.setupCompleted).toBe(true);
        expect(storageProvider.setupPhase).toBe('completed');
        expect(storageProvider.containerUrls.Post?.default).toEqual('https://alice.example/blog/');
    });

    it('finishes disconnecting after running syncs', async () => {
        // Arrange
        const events: string[] = [];
        let resumeSync!: () => void;
        let jobStarted!: () => void;
        const syncPaused = new Promise<void>((resolve) => (resumeSync = resolve));
        const syncStarted = new Promise<void>((resolve) => (jobStarted = resolve));

        fakeSyncJob({
            onRun: () => {
                jobStarted();

                return syncPaused;
            },
        });

        await connect({ onSyncCompleted: () => events.push('sync-completed') });

        const syncing = session.synchronize();

        await syncStarted;

        // Act
        const disconnected = session.disconnect().then(() => events.push('disconnected'));

        await after({ milliseconds: 10 });

        events.push('resumed');
        resumeSync();

        await Promise.all([syncing, disconnected]);

        // Assert
        expect(events).toEqual(['resumed', 'sync-completed', 'disconnected']);
    });

    it('finishes disconnecting after refreshing local changes', async () => {
        // Arrange
        const events: string[] = [];
        let resumeRefresh!: () => void;
        const refreshPaused = new Promise<void>((resolve) => (resumeRefresh = resolve));

        await connect();

        vi.spyOn(requireLocalEngine(), 'getLocalChangesets').mockImplementationOnce(async () => {
            await refreshPaused;

            events.push('refreshed');

            return [];
        });

        const refreshing = session.refreshLocalChanges();

        // Act
        const disconnected = session.disconnect().then(() => events.push('disconnected'));

        await after({ milliseconds: 10 });

        events.push('resumed');
        resumeRefresh();

        await Promise.all([refreshing, disconnected]);

        // Assert
        expect(events).toEqual(['resumed', 'refreshed', 'disconnected']);
    });

    it('notifies sync listeners', async () => {
        // Arrange
        const onSyncCompleted = vi.fn();

        fakeSyncJob();

        await connect({ onSyncCompleted });

        // Act
        await session.synchronize();

        // Assert
        expect(onSyncCompleted).toHaveBeenCalledWith({
            cancelled: false,
            error: null,
            registrationError: null,
            failures: null,
        });
    });

    it('includes registration error and SyncFailuresError in onSyncCompleted', async () => {
        // Arrange
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const docError = new Error('Doc failed');
        const fileError = new Error('File failed');
        const onSyncCompleted = vi.fn();

        fakeSyncJob({
            failedRegistrations: [Post],
            failedDocuments: [{ url: 'https://alice.example/posts/1', error: docError, isExternal: false }],
            failedFiles: [{ url: 'https://alice.example/posts/1.png', error: fileError, isExternal: false }],
        });

        await connect({ onSyncCompleted });

        // Act
        await session.synchronize();

        // Assert
        expect(onSyncCompleted).toHaveBeenCalledOnce();

        const event = onSyncCompleted.mock.calls[0]?.[0];

        expect(event.cancelled).toBe(false);
        expect(event.error).toBeNull();
        expect(event.registrationError).toBeInstanceOf(Error);
        expect(event.failures).toBeInstanceOf(SyncFailuresError);
        expect(event.failures.message).toContain('https://alice.example/posts/1');
        expect(event.failures.message).toContain('https://alice.example/posts/1.png');
        expect(event.failures.cause).toBeInstanceOf(AggregateError);
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('Failed syncing document https://alice.example/posts/1', docError);
        expect(warn).toHaveBeenCalledWith('Failed syncing file https://alice.example/posts/1.png', fileError);
    });

    it('notifies updated documents', async () => {
        // Arrange
        const onDocumentUpdated = vi.fn();
        const documentUrl = 'https://alice.example/posts/hello';

        fakeSyncJob({
            onRun: (job) =>
                (job as unknown as { _listeners: ListenersManager<SyncJobListener> })._listeners.emit(
                    'onDocumentUpdated',
                    documentUrl,
                ),
        });

        await connect({ onDocumentUpdated });

        // Act
        await session.synchronize();

        // Assert
        expect(onDocumentUpdated).toHaveBeenCalledWith(documentUrl);
    });

    it('only updates connection properties when disconnecting', async () => {
        // Arrange
        const onUpdated = vi.fn();

        await connect({ containerUrls: { Post: postContainerUrls() }, onUpdated });

        onUpdated.mockClear();

        // Act
        await session.disconnect();

        // Assert
        expect(onUpdated).toHaveBeenCalledOnce();
        expect(onUpdated).toHaveBeenCalledWith({
            connected: false,
            online: false,
            syncing: false,
            status: SyncStatuses.Disconnected,
            error: null,
            ...emptySyncFailures(),
            setupRunning: false,
            setupError: null,
            activeJob: null,
        });
    });

    it('does not start jobs after disconnecting', async () => {
        // Arrange
        const onRun = vi.fn();
        let disconnected!: Promise<void>;

        fakeSyncJob({ onRun });

        await connect({
            findTypeIndexes: async () => {
                disconnected = session.disconnect();

                return { publicTypeIndexes: [], privateTypeIndexes: [] };
            },
        });

        // Act
        await session.synchronize();
        await disconnected;

        // Assert
        expect(onRun).not.toHaveBeenCalled();
        expect(session.connected).toBe(false);
    });

    it('tracks active jobs', async () => {
        // Arrange
        let runningJob: SyncJob | null = null;
        let activeJob: SyncJob | null | undefined;

        fakeSyncJob({
            onRun: (job) => {
                runningJob = job;
                activeJob = state.activeJob;
            },
        });

        await connect();

        // Act
        await session.synchronize();

        // Assert
        expect(runningJob).not.toBeNull();
        expect(activeJob).toBe(runningJob);
        expect(session.activeJob).toBeNull();
        expect(state.activeJob).toBeNull();
    });

    it('does not cancel finished jobs when disconnecting', async () => {
        // Arrange
        const jobs: SyncJob[] = [];
        const onSyncCompleted = vi.fn();
        let typeIndexLookups = 0;
        let post: Post | null = null;
        let disconnected!: Promise<void>;

        fakeSyncJob({
            onRun: async (job) => {
                jobs.push(job);
                vi.spyOn(job, 'cancel');

                post ??= await Post.create({ title: 'During sync' });
            },
        });

        await connect({
            containerUrls: { Post: postContainerUrls() },
            onSyncCompleted,
            findTypeIndexes: async () => {
                if (++typeIndexLookups === 2) {
                    disconnected = session.disconnect();
                }

                return { publicTypeIndexes: [], privateTypeIndexes: [] };
            },
            models: [{ model: Post, registration: true }],
        });

        // Act
        await session.synchronize();
        await disconnected;

        // Assert
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.cancel).not.toHaveBeenCalled();
        expect(onSyncCompleted).toHaveBeenCalledWith({
            cancelled: true,
            error: null,
            registrationError: null,
            failures: null,
        });
    });

    it('cancels running syncs when disconnecting', async () => {
        // Arrange
        const events: string[] = [];
        let cancel!: () => Promise<void>;
        let disconnected!: Promise<void>;

        fakeSyncJob({
            onRun: (job) => {
                cancel = vi.spyOn(job, 'cancel');
                disconnected = session.disconnect();
            },
        });

        await connect({
            containerUrls: { Post: postContainerUrls() },
            onSyncCompleted: () => events.push('sync-completed'),
            onUpdated: (changes) => changes.connected === false && events.push('disconnected'),
        });

        // Act
        await session.synchronize();
        await disconnected;

        // Assert
        expect(cancel).toHaveBeenCalled();
        expect(events).toEqual(['sync-completed', 'disconnected']);
        expect(session.connected).toBe(false);
    });

    function fakeAllSyncFailures(options: Parameters<typeof fakeSyncJob>[0] = {}): void {
        fakeSyncJob({
            ...options,
            failedDocuments: [{ url: 'https://alice.example/posts/1', error: new Error(), isExternal: false }],
            failedFiles: [{ url: 'https://alice.example/posts/image.png', error: new Error(), isExternal: false }],
        });
    }
});
