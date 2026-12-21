import { fakeContainerUrl } from '@noeldemartin/testing';
import InvalidAttributesError from 'soukai-bis/errors/InvalidAttributesError';
import { clearCache } from 'soukai-bis/models/computed-attributes/helpers';
import Metadata from 'soukai-bis/models/crdts/Metadata';
import { NEW_MODEL } from 'soukai-bis/models/relations/utils/internals';
import { getModelSnapshotKey, withoutSnapshotComputedAttributes } from 'soukai-bis/models/serialization';
import Movie from 'soukai-bis/testing/stubs/Movie';
import Post from 'soukai-bis/testing/stubs/Post';
import Show from 'soukai-bis/testing/stubs/Show';
import User from 'soukai-bis/testing/stubs/User';
import WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { describe, expect, it } from 'vite-plus/test';

describe('Models serialization', () => {
    it('hydrates models with relations', async () => {
        // Arrange
        const movie = new Movie({ title: 'Spirited Away' });

        movie.relatedAction.attach({ startTime: new Date('2026-01-01T10:00:00Z') });

        await movie.save();

        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        // Act
        const hydratedMovie = await Movie.hydrate(structuredClone(freshMovie.serialize()));

        // Assert
        expect(hydratedMovie).toBeInstanceOf(Movie);
        expect(hydratedMovie.url).toEqual(movie.url);
        expect(hydratedMovie.title).toEqual('Spirited Away');
        expect(hydratedMovie.exists()).toBe(true);
        expect(hydratedMovie.documentExists()).toBe(true);
        expect(hydratedMovie.isDirty()).toBe(false);
        expect(hydratedMovie.createdAt).toEqual(freshMovie.createdAt);
        expect(hydratedMovie.updatedAt).toEqual(freshMovie.updatedAt);
        expect(hydratedMovie.metadata).toBeInstanceOf(Metadata);
        expect(hydratedMovie.metadata?.url).toEqual(freshMovie.metadata?.url);
        expect(hydratedMovie.metadata?.exists()).toBe(true);
        expect(hydratedMovie.relatedMetadata?.[NEW_MODEL]).toBeUndefined();
        expect(hydratedMovie.action).toBeInstanceOf(WatchAction);
        expect(hydratedMovie.action?.url).toEqual(freshMovie.action?.url);
        expect(hydratedMovie.action?.startTime).toEqual(new Date('2026-01-01T10:00:00Z'));
        expect(hydratedMovie.action?.movie).toBe(hydratedMovie);
    });

    it('hydrates document snapshots', async () => {
        // Arrange
        const movie = new Movie({ title: 'Spirited Away' });

        movie.relatedAction.attach({ startTime: new Date('2026-01-01T10:00:00Z') });

        await movie.save();

        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        // Act
        const snapshot = freshMovie.serialize({ documentSnapshot: true });
        const hydratedMovie = await Movie.hydrate(structuredClone(snapshot));

        // Assert
        expect(snapshot.documentUrl).toEqual(freshMovie.requireDocumentUrl());
        expect(snapshot.nodes[0]?.attributes.url).toEqual(movie.url?.slice(snapshot.documentUrl?.length));
        expect(hydratedMovie.url).toEqual(movie.url);
        expect(hydratedMovie.getSourceDocumentUrl()).toEqual(freshMovie.getSourceDocumentUrl());
        expect(hydratedMovie.metadata?.url).toEqual(freshMovie.metadata?.url);
        expect(hydratedMovie.metadata?.resourceUrl).toEqual(movie.url);
        expect(hydratedMovie.action?.url).toEqual(freshMovie.action?.url);
        expect(hydratedMovie.action?.getAttributes()).toEqual(freshMovie.action?.getAttributes());
        expect(hydratedMovie.action?.movie).toBe(hydratedMovie);
        expect(hydratedMovie.isDirty()).toBe(false);
    });

    it('keeps source documents and relation state in document snapshots', async () => {
        // Arrange
        const movie = new Movie({ title: 'Spirited Away' });

        movie.relatedAction.attach({ startTime: new Date('2026-01-01T10:00:00Z') });

        await movie.save();

        const freshMovie = await Movie.findOrFail(movie.requireUrl());
        const otherDocumentUrl = `${freshMovie.requireDocumentUrl()}-other`;

        freshMovie.action?.setSourceDocumentUrl(otherDocumentUrl);
        freshMovie.metadata?.setSourceDocumentUrl(null);

        // Act
        const snapshot = freshMovie.serialize({ documentSnapshot: true });
        const hydratedMovie = await Movie.hydrate(structuredClone(snapshot));

        // Assert
        expect(snapshot.nodes[0]?.sourceDocumentUrl).toBeUndefined();
        expect(snapshot.nodes[0]?.relations?.action).toBeTypeOf('number');
        expect(hydratedMovie.getSourceDocumentUrl()).toEqual(freshMovie.requireDocumentUrl());
        expect(hydratedMovie.action?.getSourceDocumentUrl()).toEqual(otherDocumentUrl);
        expect(hydratedMovie.metadata?.getSourceDocumentUrl()).toBeNull();
        expect(hydratedMovie.getRelation('action').loaded).toBe(true);
        expect(hydratedMovie.getRelation('action').documentModelsLoaded).toBe(true);
    });

    it('changes snapshot keys when schemas change', () => {
        // Arrange
        const key = getModelSnapshotKey(Movie);
        const relation = Movie.getRelation('action');
        const autoload = relation.options.autoload;

        // Act
        relation.options.autoload = !(autoload ?? true);

        const modifiedKey = getModelSnapshotKey(Movie);

        relation.options.autoload = autoload;

        // Assert
        expect(modifiedKey).not.toEqual(key);
        expect(getModelSnapshotKey(Movie)).toEqual(key);
    });

    it('keeps snapshot keys when relation classes are renamed by minifiers', () => {
        // Arrange
        const key = getModelSnapshotKey(Movie);
        const relationClass = Movie.getRelation('action').relationClass;
        const name = Object.getOwnPropertyDescriptor(relationClass, 'name');

        // Act
        Object.defineProperty(relationClass, 'name', { value: 'Mv', configurable: true });

        let minifiedKey: string;

        try {
            minifiedKey = getModelSnapshotKey(Movie);
        } finally {
            name
                ? Object.defineProperty(relationClass, 'name', name)
                : delete (relationClass as { name?: string }).name;
        }

        // Assert
        expect(minifiedKey).toEqual(key);
    });

    it('excludes container-invalidated computed attributes from document snapshots', async () => {
        // Arrange
        const show = await Show.create({ name: 'Breaking Bad' });

        await show.loadRelation('seasons');

        // Act
        const serialized = show.serialize();
        const snapshot = show.serialize({ documentSnapshot: true });

        // Assert
        expect(serialized.nodes[0]?.computed).toEqual({ pendingEpisodeDates: [] });
        expect(snapshot.nodes[0]?.computed).toBeUndefined();
    });

    it('updates hydrated models', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spirited Away' });
        const hydratedMovie = await Movie.hydrate(structuredClone(movie.serialize()));

        // Act
        await hydratedMovie.update({ title: 'Princess Mononoke' });

        // Assert
        const freshMovie = await Movie.findOrFail(movie.url);

        expect(freshMovie.title).toEqual('Princess Mononoke');
        expect(freshMovie.createdAt).toEqual(movie.createdAt);
    });

    it('keeps original attributes of hydrated models', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spirited Away' });
        const hydratedMovie = await Movie.hydrate(structuredClone(movie.serialize()));

        // Act
        hydratedMovie.setAttribute('title', 'Princess Mononoke');

        // Assert
        expect(hydratedMovie.title).toEqual('Princess Mononoke');
        expect(hydratedMovie.getOriginalAttribute('title')).toEqual('Spirited Away');
        expect(hydratedMovie.isDirty('title')).toBe(true);
    });

    it('only skips validations while hydrating', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spirited Away' });

        await Movie.hydrate(structuredClone(movie.serialize()));

        // Act
        const newMovie = new Movie({ title: 'Princess Mononoke' });

        // Assert
        expect(newMovie.metadata).toBeInstanceOf(Metadata);
        expect(() => new User({ name: 'John Doe', email: 'invalid-email' })).toThrow(InvalidAttributesError);
    });

    it('hydrates computed attributes and shared instances', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const user = await User.createAt(containerUrl, { name: 'Alice' });
        const post = await Post.create({ title: 'Hello World', authorUrl: user.url });

        user.relatedPosts.related = [post];
        user.relatedLastPost.related = post;

        // Act
        const hydratedUser = await User.hydrate(structuredClone(user.serialize()));

        // Assert
        expect(hydratedUser.postTitles.value).toEqual(['Hello World']);
        expect(hydratedUser.posts?.[0]).toBeInstanceOf(Post);
        expect(hydratedUser.posts?.[0]?.title).toEqual('Hello World');
        expect(hydratedUser.lastPost).toBe(hydratedUser.posts?.[0]);
        expect(hydratedUser.isRelationLoaded('friends')).toBe(false);
    });

    it('hydrates computed attributes without cache', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });

        await user.loadRelation('posts');
        await user.relatedPosts.create({ title: 'Hello World' });

        const serialized = structuredClone(user.serialize());

        await clearCache();

        // Act
        const hydratedUser = await User.hydrate(serialized);

        // Assert
        expect(serialized.nodes[0]?.computed).toEqual({ postTitles: ['Hello World'] });
        expect(hydratedUser.postTitles.value).toEqual(['Hello World']);
    });

    it('restores computed attributes of snapshots without computed attributes from cache', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });

        await user.loadRelation('posts');
        await user.relatedPosts.create({ title: 'Hello World' });
        await user.loadComputedAttributes();

        user.relatedPosts.unload();

        const snapshot = user.serialize({ documentSnapshot: true });
        const strippedSnapshot = structuredClone(withoutSnapshotComputedAttributes(snapshot));

        // Act
        const hydratedUser = await User.hydrate(strippedSnapshot);

        // Assert
        expect(snapshot.nodes[0]?.computed).toEqual({ postTitles: ['Hello World'] });
        expect(strippedSnapshot.nodes[0]?.computed).toBeUndefined();
        expect(hydratedUser.isRelationLoaded('posts')).toBe(false);
        expect(hydratedUser.postTitles.value).toEqual(['Hello World']);
    });
});
