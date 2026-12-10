import SoukaiError from 'soukai-bis/errors/SoukaiError';
import Post from 'soukai-bis/testing/stubs/Post';
import PostsCollection from 'soukai-bis/testing/stubs/PostsCollection';
import { describe, expect, it } from 'vite-plus/test';

import { contains, isContainedBy } from './utils/fluent';

describe('ContainsRelation', () => {
    it('does not cascade deletes', () => {
        expect(() => contains('Post').onDelete('cascade')).toThrow(SoukaiError);
        expect(() => isContainedBy('PostsCollection').onDelete('cascade')).toThrow(SoukaiError);
        expect(contains('Post').onDelete(null).options.onDelete).toBeNull();
        expect(isContainedBy('PostsCollection').onDelete(null).options.onDelete).toBeNull();
    });

    it('creates related model', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });

        // Act
        const post = await collection.relatedPosts.create({ title: 'Hello World' });

        // Assert
        expect(post.exists()).toBe(true);
        expect(post.url?.startsWith('https://example.com/posts/')).toBe(true);
        expect(collection.resourceUrls).toContain(post.getDocumentUrl());
    });

    it('saves related model', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });
        const post = new Post({ title: 'Hello World' });

        collection.relatedPosts.attach(post);

        // Act
        await collection.relatedPosts.save(post);

        // Assert
        expect(post.exists()).toBe(true);
        expect(post.url?.startsWith('https://example.com/posts/')).toBe(true);
        expect(collection.resourceUrls).toContain(post.getDocumentUrl());
    });

    it('saves related model with default container', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'local://posts/' });
        const post = new Post({ title: 'Hello World' });

        collection.relatedPosts.attach(post);

        // Act
        await collection.relatedPosts.save(post);

        // Assert
        expect(post.exists()).toBe(true);
        expect(post.url?.startsWith('local://posts/')).toBe(true);
        expect(collection.resourceUrls).toContain(post.getDocumentUrl());
    });

    it('mints URL inside the container on attach', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });

        // Act
        const post = collection.relatedPosts.attach({ title: 'Attached Post' });

        await post.save();

        // Assert
        expect(post.url?.startsWith('https://example.com/posts/')).toBe(true);
        expect(collection.resourceUrls).toContain(post.getDocumentUrl());
    });

    it('does not include contained models in container document models on save', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });
        const post = await collection.relatedPosts.create({ title: 'Original Title' });
        const freshCollection = await PostsCollection.findOrFail(collection.requireUrl());

        await freshCollection.loadRelation('posts');

        const loadedPost = freshCollection.posts?.[0] as Post;

        // Act
        loadedPost.title = 'Updated Title';

        await freshCollection.save();

        // Assert
        expect(loadedPost.isDirty('title')).toBe(true);

        const freshPost = await Post.findOrFail(post.requireUrl());

        expect(freshPost.title).toBe('Original Title');
    });

    it('supports saving when unloaded and bulk create/save', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });
        const first = await collection.relatedPosts.create({ title: 'First' });
        const unloadedCollection = await PostsCollection.findOrFail(collection.requireUrl());
        const second = new Post({ title: 'Second' });

        // Act - Save unloaded
        await unloadedCollection.relatedPosts.save(second);

        // Assert - Save unloaded
        expect(unloadedCollection.relatedPosts.loaded).toBe(false);
        expect(second.exists()).toBe(true);
        expect(second.url?.startsWith('https://example.com/posts/')).toBe(true);
        expect(unloadedCollection.resourceUrls).toContain(first.getDocumentUrl());
        expect(unloadedCollection.resourceUrls).toContain(second.getDocumentUrl());

        // Arrange - Bulk create
        await unloadedCollection.loadRelation('posts');

        // Act - Bulk create
        const created = await unloadedCollection.relatedPosts.create([{ title: 'Third' }, { title: 'Fourth' }]);

        // Assert - Bulk create
        expect(created).toHaveLength(2);
        expect(unloadedCollection.posts).toHaveLength(4);
    });

    it('deletes models by URL and all at once', async () => {
        // Arrange
        const collection = await PostsCollection.create({ url: 'https://example.com/posts/' });
        const [first, second] = await collection.relatedPosts.create([{ title: 'First' }, { title: 'Second' }]);

        // Act - Delete by URL
        await collection.relatedPosts.delete(first!.requireUrl());

        // Assert - Delete by URL
        expect(collection.posts).toHaveLength(1);
        expect(await Post.find(first!.requireUrl())).toBeNull();

        // Act - Delete all
        await collection.relatedPosts.deleteAll();

        // Assert - Delete all
        expect(collection.posts).toHaveLength(0);
        expect(await Post.find(second!.requireUrl())).toBeNull();
    });
});
