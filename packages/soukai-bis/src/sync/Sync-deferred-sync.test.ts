import { requireLocalEngine } from 'soukai-bis/engines/state';
import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it, vi } from 'vite-plus/test';

import Sync from './Sync';
import { connect, fakeSyncJob, postContainerUrls, session } from './testing/helpers';

describe('Sync deferred sync', () => {
    it('defers auto push until the operation finishes', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        const result = await Sync.withDeferredSync(async () => {
            await Post.create({ title: 'Deferred' });
            await session.refreshLocalChanges();
            await vi.advanceTimersByTimeAsync(1000);

            expect(Sync.syncDeferred).toBe(true);
            expect(synchronize).not.toHaveBeenCalled();

            return 'done';
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(result).toEqual('done');
        expect(Sync.syncDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('counts local changes once when the operation finishes', async () => {
        // Arrange
        await setupAutoPush();

        const getLocalChangesets = vi.spyOn(requireLocalEngine(), 'getLocalChangesets');

        // Act
        await Sync.withDeferredSync(async () => {
            await Post.create({ title: 'First' });
            await Post.create({ title: 'Second' });
            await Post.create({ title: 'Third' });

            expect(getLocalChangesets).not.toHaveBeenCalled();
        });

        // Assert
        expect(getLocalChangesets).toHaveBeenCalledOnce();
        expect(session.localChangesCount).toBeGreaterThan(0);
    });

    it('cancels pending auto push when entering a deferred operation', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        await Post.create({ title: 'Pending' });
        await session.refreshLocalChanges();

        // Act
        await Sync.withDeferredSync(async () => {
            await vi.advanceTimersByTimeAsync(1000);

            expect(synchronize).not.toHaveBeenCalled();
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('resumes auto push when a deferred operation fails', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        await expect(
            Sync.withDeferredSync(async () => {
                await Post.create({ title: 'Partial' });
                await session.refreshLocalChanges();

                throw new Error('Cancelled');
            }),
        ).rejects.toThrow('Cancelled');

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.syncDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('preserves the operation error if resuming auto push fails', async () => {
        // Arrange
        await setupAutoPush();

        vi.spyOn(Sync.requireInstance(), 'refreshLocalChanges').mockRejectedValueOnce(new Error('Refresh failed'));

        // Act & Assert
        await expect(
            Sync.withDeferredSync(() => {
                throw new Error('Operation failed');
            }),
        ).rejects.toThrow('Operation failed');

        expect(Sync.syncDeferred).toBe(false);
    });

    it('does not trigger auto push after deferring when autoPush is disabled', async () => {
        // Arrange
        const synchronize = await setupAutoPush({ autoPush: false });

        // Act
        await Sync.withDeferredSync(async () => {
            await Post.create({ title: 'Offline' });
            await session.refreshLocalChanges();
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
    });

    it('keeps auto push deferred until nested operations finish', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        await Sync.withDeferredSync(async () => {
            await Sync.withDeferredSync(async () => {
                await Post.create({ title: 'Nested' });
                await session.refreshLocalChanges();
            });

            await vi.advanceTimersByTimeAsync(1000);

            expect(Sync.syncDeferred).toBe(true);
            expect(synchronize).not.toHaveBeenCalled();
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.syncDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('does not trigger auto push when coming back online during a deferred operation', async () => {
        // Arrange
        const synchronize = await setupAutoPush({ online: false });

        // Act
        await Sync.withDeferredSync(async () => {
            await Post.create({ title: 'Offline change' });
            await session.refreshLocalChanges();

            session.setOnline(true);

            await vi.advanceTimersByTimeAsync(1000);

            expect(synchronize).not.toHaveBeenCalled();
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('does not trigger auto push when no local changes were made', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        await Sync.withDeferredSync(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
    });

    it('supports explicit deferSync and resumeSync calls', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        Sync.deferSync();
        Sync.deferSync();

        await Post.create({ title: 'Manual' });
        await session.refreshLocalChanges();
        await Sync.resumeSync();
        await vi.advanceTimersByTimeAsync(1000);

        expect(Sync.syncDeferred).toBe(true);
        expect(synchronize).not.toHaveBeenCalled();

        await Sync.resumeSync();
        await Sync.resumeSync();
        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.syncDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('polls periodically and stops on disconnect', async () => {
        // Arrange
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'completed',
            pollingInterval: 5000,
            models: [{ model: Post, registration: true }],
        });

        vi.useFakeTimers();
        session.setPollingInterval(5000);

        const synchronize = vi.spyOn(session, 'synchronize');

        // Act
        await vi.advanceTimersByTimeAsync(12000);

        expect(synchronize).toHaveBeenCalledTimes(2);

        await session.disconnect();
        await vi.advanceTimersByTimeAsync(10000);

        // Assert
        expect(synchronize).toHaveBeenCalledTimes(2);
    });

    it('defers polling while sync is deferred and syncs when resumed', async () => {
        // Arrange
        const synchronize = await setupPolling();

        // Act
        await Sync.withDeferredSync(async () => {
            await vi.advanceTimersByTimeAsync(6000);

            expect(synchronize).not.toHaveBeenCalled();
        });

        // Assert
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('updates local changes count before consuming pending polls', async () => {
        // Arrange
        const synchronize = await setupPolling();
        const localChangesCounts: number[] = [];

        synchronize.mockImplementation(async () => {
            localChangesCounts.push(session.localChangesCount);
        });

        // Act
        await Sync.withDeferredSync(async () => {
            await Post.create({ title: 'Deferred' });
            await vi.advanceTimersByTimeAsync(6000);

            expect(session.localChangesCount).toEqual(0);
        });

        // Assert
        expect(localChangesCounts).toEqual([1]);
        expect(session.localChangesCount).toEqual(1);
    });

    it('keeps pending polls when sync is deferred again while resuming', async () => {
        // Arrange
        const synchronize = await setupPolling();

        Sync.deferSync();
        await vi.advanceTimersByTimeAsync(6000);

        // Act
        const resuming = Sync.resumeSync();

        Sync.deferSync();
        await resuming;

        // Assert
        expect(synchronize).not.toHaveBeenCalled();

        // Act - Resume again
        await Sync.resumeSync();

        // Assert - Resume again
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('clears pending poll when polling is disabled', async () => {
        // Arrange
        const synchronize = await setupPolling();

        // Act
        await Sync.withDeferredSync(async () => {
            await vi.advanceTimersByTimeAsync(6000);

            session.setPollingInterval(null);
        });

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
    });

    it('does not poll before setup is completed', async () => {
        // Arrange
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'migrated',
            resumeSetupOnConnect: false,
            models: [{ model: Post, registration: true }],
        });

        vi.useFakeTimers();
        session.setPollingInterval(5000);

        const synchronize = vi.spyOn(session, 'synchronize');

        // Act
        await vi.advanceTimersByTimeAsync(12000);

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
        expect(Sync.setupPhase).toBe('migrated');
    });

    async function setupPolling() {
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'completed',
            models: [{ model: Post, registration: true }],
        });

        vi.useFakeTimers();
        session.setPollingInterval(5000);

        return vi.spyOn(session, 'synchronize');
    }

    async function setupAutoPush(options: { autoPush?: boolean; online?: boolean } = {}) {
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupPhase: 'completed',
            autoPush: true,
            models: [{ model: Post, registration: true }],
            ...options,
        });

        vi.useFakeTimers();

        return vi.spyOn(session, 'synchronize');
    }
});
