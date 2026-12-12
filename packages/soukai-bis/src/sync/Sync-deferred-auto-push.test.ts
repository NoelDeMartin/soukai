import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it, vi } from 'vite-plus/test';

import Sync from './Sync';
import { connect, fakeSyncJob, postContainerUrls, session } from './testing/helpers';

describe('Sync deferred auto push', () => {
    it('defers auto push until the operation finishes', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        const result = await Sync.withDeferredAutoPush(async () => {
            await Post.create({ title: 'Deferred' });
            await session.refreshLocalChanges();
            await vi.advanceTimersByTimeAsync(1000);

            expect(Sync.autoPushDeferred).toBe(true);
            expect(synchronize).not.toHaveBeenCalled();

            return 'done';
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(result).toEqual('done');
        expect(Sync.autoPushDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('cancels pending auto push when entering a deferred operation', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        await Post.create({ title: 'Pending' });
        await session.refreshLocalChanges();

        // Act
        await Sync.withDeferredAutoPush(async () => {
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
            Sync.withDeferredAutoPush(async () => {
                await Post.create({ title: 'Partial' });
                await session.refreshLocalChanges();

                throw new Error('Cancelled');
            }),
        ).rejects.toThrow('Cancelled');

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.autoPushDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('preserves the operation error if resuming auto push fails', async () => {
        // Arrange
        await setupAutoPush();

        vi.spyOn(session, 'refreshLocalChanges').mockRejectedValueOnce(new Error('Refresh failed'));

        // Act & Assert
        await expect(
            Sync.withDeferredAutoPush(() => {
                throw new Error('Operation failed');
            }),
        ).rejects.toThrow('Operation failed');

        expect(Sync.autoPushDeferred).toBe(false);
    });

    it('does not trigger auto push after deferring when autoPush is disabled', async () => {
        // Arrange
        const synchronize = await setupAutoPush({ autoPush: false });

        // Act
        await Sync.withDeferredAutoPush(async () => {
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
        await Sync.withDeferredAutoPush(async () => {
            await Sync.withDeferredAutoPush(async () => {
                await Post.create({ title: 'Nested' });
                await session.refreshLocalChanges();
            });

            await vi.advanceTimersByTimeAsync(1000);

            expect(Sync.autoPushDeferred).toBe(true);
            expect(synchronize).not.toHaveBeenCalled();
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.autoPushDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    it('does not trigger auto push when coming back online during a deferred operation', async () => {
        // Arrange
        const synchronize = await setupAutoPush({ online: false });

        // Act
        await Sync.withDeferredAutoPush(async () => {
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
        await Sync.withDeferredAutoPush(async () => {
            await vi.advanceTimersByTimeAsync(1000);
        });

        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(synchronize).not.toHaveBeenCalled();
    });

    it('supports explicit deferAutoPush and resumeAutoPush calls', async () => {
        // Arrange
        const synchronize = await setupAutoPush();

        // Act
        Sync.deferAutoPush();
        Sync.deferAutoPush();

        await Post.create({ title: 'Manual' });
        await session.refreshLocalChanges();
        await Sync.resumeAutoPush();
        await vi.advanceTimersByTimeAsync(1000);

        expect(Sync.autoPushDeferred).toBe(true);
        expect(synchronize).not.toHaveBeenCalled();

        await Sync.resumeAutoPush();
        await Sync.resumeAutoPush();
        await vi.advanceTimersByTimeAsync(1000);

        // Assert
        expect(Sync.autoPushDeferred).toBe(false);
        expect(synchronize).toHaveBeenCalledOnce();
    });

    async function setupAutoPush(options: { autoPush?: boolean; online?: boolean } = {}) {
        fakeSyncJob();

        await connect({
            containerUrls: { Post: postContainerUrls() },
            setupState: 'completed',
            autoPush: true,
            models: [{ model: Post, registration: true }],
            ...options,
        });

        vi.useFakeTimers();

        return vi.spyOn(session, 'synchronize');
    }
});
