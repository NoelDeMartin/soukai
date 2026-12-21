import { after } from '@noeldemartin/utils';
import { requireEngine } from 'soukai-bis/engines/state';
import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncJobConfig } from 'soukai-bis/jobs/sync/SyncJob';
import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it, vi } from 'vite-plus/test';

import Sync from './Sync';
import SyncSession from './SyncSession';
import FakeSyncStorageProvider from './testing/FakeSyncStorageProvider';
import { connect, fakeSyncJob, postContainerUrls, session, state, storage } from './testing/helpers';

describe('SyncSession sources', () => {
    const source: SyncSource = { containerUrl: 'https://bob.example/posts/', models: [Post] };

    it('passes sources to sync jobs', async () => {
        // Arrange
        let config: SyncJobConfig | null = null;

        fakeSyncJob({ onRun: (job) => (config = (job as unknown as { config: SyncJobConfig }).config) });

        await connect({ models: [{ model: Post, registration: true }] });

        await Sync.addSource(source);

        // Act
        await session.synchronize();

        // Assert
        expect(config).toMatchObject({ sources: [source] });
    });

    it('adds sources once', async () => {
        // Arrange
        await connect();

        // Act
        await Sync.addSource(source);
        await Sync.addSource({ ...source });

        // Assert
        expect(Sync.sources).toEqual([source]);
        expect(Sync.hasSource(source)).toBe(true);
    });

    it('restores sources when connecting', async () => {
        // Act
        await connect({ sources: [source] });

        // Assert
        expect(Sync.sources).toEqual([source]);
    });

    it('discovers models in sources', async () => {
        // Arrange
        const instanceSource: SyncSource = { instanceUrl: 'https://carol.example/posts/hello#it', models: [Post] };

        await connect();

        // Act
        await Sync.addSource(source);
        await Sync.addSource(instanceSource);

        // Assert
        expect(Sync.getDiscoveryUrls(Post)).toEqual([
            Post.defaultContainerUrl,
            source.containerUrl,
            instanceSource.instanceUrl,
        ]);
    });

    it('emits onContainersUpdated when sources change', async () => {
        // Arrange
        const onContainersUpdated = vi.fn();

        await connect();

        Sync.listeners.add({ onContainersUpdated });

        // Act
        await Sync.addSource(source);
        await Sync.removeSource(source);

        // Assert
        expect(onContainersUpdated).toHaveBeenNthCalledWith(1, Post, [Post.defaultContainerUrl, source.containerUrl]);
        expect(onContainersUpdated).toHaveBeenNthCalledWith(2, Post, [Post.defaultContainerUrl]);
    });

    it('saves sources', async () => {
        // Arrange
        const otherSource: SyncSource = { containerUrl: 'https://carol.example/posts/', models: [Post] };

        await connect();

        // Act
        await Sync.addSource(source);
        await Sync.addSource(otherSource);

        await Sync.removeSource(source);

        // Assert
        expect(storage.sources).toEqual([otherSource]);
    });

    it('manages sources without sessions', async () => {
        // Arrange
        const storageProvider = new FakeSyncStorageProvider();
        const otherSource: SyncSource = { containerUrl: 'https://carol.example/posts/', models: [Post] };

        await Sync.boot({ storageProvider });
        await Sync.addSource(source);
        await Sync.addSource(otherSource);

        const externalPost = await new Post({ title: 'Managed' }).save({ containerUrl: source.containerUrl });

        // Act
        await Sync.removeSource(source);

        // Assert
        await expect(requireEngine().readDocumentIfExists(externalPost.requireDocumentUrl())).resolves.toBeNull();
        expect(Sync.sources).toEqual([otherSource]);
        expect(storageProvider.sources).toEqual([otherSource]);
    });

    it('fails adding sources before booting', async () => {
        // Act & Assert
        await expect(Sync.addSource(source)).rejects.toThrow(/hasn't been booted/);
        expect(Sync.sources).toEqual([]);
    });

    it('fails adding sources with models that are not booted', async () => {
        // Arrange
        const UnbootedPost = class extends Post {};

        await connect();

        // Act & Assert
        await expect(Sync.addSource({ ...source, models: [UnbootedPost] })).rejects.toThrow(/class isn't booted/);
        expect(Sync.sources).toEqual([]);
    });

    it('fails connecting with sources with models that are not booted', async () => {
        // Arrange
        const UnbootedPost = class extends Post {};

        // Act & Assert
        await expect(connect({ sources: [{ ...source, models: [UnbootedPost] }] })).rejects.toThrow(
            /class isn't booted/,
        );
        expect(Sync.session).toBeNull();
        await expect(connect()).resolves.toBeInstanceOf(SyncSession);
    });

    it('does not track containers of models created in sources', async () => {
        // Arrange
        await connect({ containerUrls: { Post: postContainerUrls() }, models: [{ model: Post, registration: true }] });

        await Sync.addSource(source);

        // Act
        await new Post({ title: 'Managed' }).save({ containerUrl: source.containerUrl });

        // Assert
        await session.refreshLocalChanges();

        expect(state.containerUrls?.Post?.unlisted).toEqual([]);
        expect(state.localChangesCount).toBe(1);
    });

    it('removes sources discarding unsynced changes', async () => {
        // Arrange
        await connect({ containerUrls: { Post: postContainerUrls() }, models: [{ model: Post, registration: true }] });

        await Sync.addSource(source);

        const ownPost = await Post.create({ title: 'Mine' });
        const externalPost = await new Post({ title: 'Managed' }).save({ containerUrl: source.containerUrl });

        // Act
        await Sync.removeSource(source);

        // Assert
        await expect(requireEngine().readDocumentIfExists(externalPost.requireDocumentUrl())).resolves.toBeNull();
        await expect(requireEngine().readDocumentIfExists(ownPost.requireDocumentUrl())).resolves.not.toBeNull();
        expect(state.localChangesCount).toBe(1);
        expect(Sync.sources).toEqual([]);
    });

    it('removes instance sources', async () => {
        // Arrange
        await connect();

        const externalPost = await new Post({ title: 'Managed' }).save({ containerUrl: source.containerUrl });
        const otherPost = await new Post({ title: 'Other' }).save({ containerUrl: source.containerUrl });
        const instanceSource: SyncSource = { instanceUrl: externalPost.requireUrl(), models: [Post] };

        await Sync.addSource(instanceSource);

        // Act
        await Sync.removeSource(instanceSource);

        // Assert
        await expect(requireEngine().readDocumentIfExists(externalPost.requireDocumentUrl())).resolves.toBeNull();
        await expect(requireEngine().readDocumentIfExists(otherPost.requireDocumentUrl())).resolves.not.toBeNull();
        expect(Sync.sources).toEqual([]);
    });

    it.each([
        ['default containers', { default: 'https://alice.example/posts/' }],
        ['registered containers', { registered: ['https://alice.example/posts/'] }],
        ['unlisted containers', { unlisted: ['https://alice.example/posts/'] }],
        ['registered instances', { instances: ['https://alice.example/posts/nested/post#it'] }],
    ])('keeps local data when removing instance sources in %s', async (_, containerUrls) => {
        // Arrange
        const instanceSource: SyncSource = {
            instanceUrl: 'https://alice.example/posts/nested/post#it',
            models: [Post],
        };

        await connect({
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/other/', ...containerUrls }) },
            models: [{ model: Post, registration: true }],
        });
        await Sync.addSource(instanceSource);

        const post = await Post.create({ url: instanceSource.instanceUrl, title: 'Mine' });

        // Act
        await Sync.removeSource(instanceSource);

        // Assert
        await expect(requireEngine().readDocumentIfExists(post.requireDocumentUrl())).resolves.not.toBeNull();
        expect(state.localChangesCount).toBe(1);
        expect(Sync.sources).toEqual([]);
    });

    it('keeps local data when removing container sources in registered containers', async () => {
        // Arrange
        const nestedSource: SyncSource = { containerUrl: 'https://alice.example/posts/nested/', models: [Post] };

        await connect({ containerUrls: { Post: postContainerUrls() }, models: [{ model: Post, registration: true }] });
        await Sync.addSource(nestedSource);

        const post = await new Post({ title: 'Mine' }).save({ containerUrl: nestedSource.containerUrl });

        // Act
        await Sync.removeSource(nestedSource);

        // Assert
        await expect(requireEngine().readDocumentIfExists(post.requireDocumentUrl())).resolves.not.toBeNull();
        expect(state.localChangesCount).toBe(1);
    });

    it.each([
        ['default containers', { default: 'https://alice.example/data/posts/' }],
        ['registered containers', { registered: ['https://alice.example/data/posts/'] }],
        ['unlisted containers', { unlisted: ['https://alice.example/data/posts/'] }],
        ['registered instances', { instances: ['https://alice.example/data/posts/post#it'] }],
    ])('keeps local data when removing sources containing %s', async (_, containerUrls) => {
        // Arrange
        const parentSource: SyncSource = { containerUrl: 'https://alice.example/data/', models: [Post] };

        await connect({
            containerUrls: { Post: postContainerUrls({ default: 'https://alice.example/other/', ...containerUrls }) },
            models: [{ model: Post, registration: true }],
        });
        await Sync.addSource(parentSource);

        const post = await Post.create({ url: 'https://alice.example/data/posts/post#it', title: 'Mine' });

        // Act
        await Sync.removeSource(parentSource);

        // Assert
        await expect(requireEngine().readDocumentIfExists(post.requireDocumentUrl())).resolves.not.toBeNull();
        expect(state.localChangesCount).toBe(1);
        expect(Sync.sources).toEqual([]);
    });

    it('keeps local data when removing sources containing other sources', async () => {
        // Arrange
        const nestedSource: SyncSource = { containerUrl: `${source.containerUrl}nested/`, models: [Post] };

        await connect({ containerUrls: { Post: postContainerUrls() }, models: [{ model: Post, registration: true }] });
        await Sync.addSource(source);
        await Sync.addSource(nestedSource);

        const post = await new Post({ title: 'Managed' }).save({ containerUrl: nestedSource.containerUrl });

        // Act
        await Sync.removeSource(source);

        // Assert
        await expect(requireEngine().readDocumentIfExists(post.requireDocumentUrl())).resolves.not.toBeNull();
        expect(state.localChangesCount).toBe(1);
        expect(Sync.sources).toEqual([nestedSource]);
    });

    it('keeps local data when removing sources in other sources', async () => {
        // Arrange
        const nestedSource: SyncSource = { containerUrl: `${source.containerUrl}nested/`, models: [Post] };

        await connect();
        await Sync.addSource(source);
        await Sync.addSource(nestedSource);

        const post = await new Post({ title: 'Managed' }).save({ containerUrl: nestedSource.containerUrl });

        // Act
        await Sync.removeSource(nestedSource);

        // Assert
        await expect(requireEngine().readDocumentIfExists(post.requireDocumentUrl())).resolves.not.toBeNull();
        expect(Sync.sources).toEqual([source]);
    });

    it('removes sources without local documents', async () => {
        // Arrange
        const otherSource: SyncSource = { containerUrl: 'https://carol.example/posts/', models: [Post] };

        await connect();

        await Sync.addSource(source);
        await Sync.addSource(otherSource);

        // Act
        await Sync.removeSource(otherSource);

        // Assert
        expect(Sync.sources).toEqual([source]);
    });

    it('removes sources after running syncs', async () => {
        // Arrange
        let pulledPost: Post | null = null;
        let resumeSync!: () => void;
        const syncPaused = new Promise<void>((resolve) => (resumeSync = resolve));

        fakeSyncJob({
            onRun: async () => {
                await syncPaused;

                pulledPost ??= await new Post({ title: 'Pulled' }).save({ containerUrl: source.containerUrl });
            },
        });

        await connect({ models: [{ model: Post, registration: true }] });

        await Sync.addSource(source);

        // Act
        const syncing = session.synchronize();
        const removing = Sync.removeSource(source);

        await after({ milliseconds: 10 });

        resumeSync();

        await Promise.all([syncing, removing]);

        // Assert
        expect(pulledPost).not.toBeNull();
        await expect(
            requireEngine().readDocumentIfExists((pulledPost as unknown as Post).requireDocumentUrl()),
        ).resolves.toBeNull();
        expect(state.localChangesCount).toBe(0);
        expect(Sync.sources).toEqual([]);
    });

    it('emits onDocumentDeleted when removing container and instance sources', async () => {
        // Arrange
        const deletedUrls: string[] = [];

        Sync.listeners.add({ onDocumentDeleted: (url) => deletedUrls.push(url) });

        await connect();

        const containerPost = await new Post({ title: 'Container' }).save({ containerUrl: source.containerUrl });
        const instancePost = await new Post({ title: 'Instance' }).save({ containerUrl: 'https://carol.example/p/' });
        const instanceSource: SyncSource = { instanceUrl: instancePost.requireUrl(), models: [Post] };

        await Sync.addSource(source);
        await Sync.addSource(instanceSource);

        // Act
        await Sync.removeSource(source);
        await Sync.removeSource(instanceSource);

        // Assert
        expect(deletedUrls).toContain(containerPost.requireDocumentUrl());
        expect(deletedUrls).toContain(instancePost.requireDocumentUrl());
    });
});
