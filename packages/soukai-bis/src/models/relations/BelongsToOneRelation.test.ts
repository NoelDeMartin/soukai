import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { bootModels } from 'soukai-bis/models/registry';
import { defineSchema } from 'soukai-bis/models/schema';
import type { ModelWithTimestamps, ModelWithUrl } from 'soukai-bis/models/types';
import Movie from 'soukai-bis/testing/stubs/Movie';
import Post from 'soukai-bis/testing/stubs/Post';
import ReviewedMovie from 'soukai-bis/testing/stubs/ReviewedMovie';
import User from 'soukai-bis/testing/stubs/User';
import WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { engine } from 'soukai-bis/testing/utils/engines';
import { metadataJsonLD } from 'soukai-bis/testing/utils/rdf';
import { describe, expect, it } from 'vite-plus/test';
import { z } from 'zod';

import { belongsToOne } from './utils/fluent';
import { MODEL_IN_OTHER_DOCUMENT_ID } from './utils/internals';

describe('BelongsToOneRelation', () => {
    it("doesn't clear foreign keys when detaching from models marked for deletion", async () => {
        // Arrange
        const movie = await ReviewedMovie.create({ title: 'Spiderman' });
        const review = movie.relatedReview.attach({}, { mintUrl: true });
        const rating = review.relatedRating.attach({ ratingValue: 8 }, { mintUrl: true });

        await movie.save();

        // Act
        review.markForDeletion();
        review.relatedRating.detach({ delete: true });

        // Assert
        expect(review.reviewRatingUrl).toEqual(rating.url);
        expect(review.isDirty('reviewRatingUrl')).toBe(false);
        expect(rating.isMarkedForDeletion()).toBe(true);
    });

    it('creates related models', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Whisper of the Heart' });

        // Act
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Assert
        expect(movie.action).toBeInstanceOf(WatchAction);
        expect(movie.action?.url).toBe(action.url);

        await expect(engine.documents[movie.requireDocumentUrl()]?.graph).toEqualJsonLD({
            '@graph': [
                {
                    '@id': movie.url,
                    '@type': 'https://schema.org/Movie',
                    'https://schema.org/name': 'Whisper of the Heart',
                },
                metadataJsonLD(movie as ModelWithUrl<Movie> & ModelWithTimestamps<Movie>),
                {
                    '@id': action.url,
                    '@type': 'https://schema.org/WatchAction',
                    'https://schema.org/object': { '@id': movie.url },
                    'https://schema.org/startTime': {
                        '@value': action.startTime?.toISOString(),
                        '@type': 'http://www.w3.org/2001/XMLSchema#dateTime',
                    },
                },
                metadataJsonLD(action as ModelWithUrl<WatchAction> & ModelWithTimestamps<WatchAction>),
            ],
        });
    });

    it('associates and disassociates foreign-key URLs', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const post = await Post.create({ title: 'Hello' });

        await alice.loadRelation('posts');
        await alice.relatedPosts.save(post);

        // Act - Associate same URL (no-op)
        post.relatedAuthor.associate(alice.requireUrl());

        // Assert - Associate same URL
        expect(post.authorUrl).toBe(alice.url);
        expect(post.relatedAuthor.loaded).toBe(true);
        expect(alice.posts).toHaveLength(1);

        // Act - Associate
        post.relatedAuthor.associate(bob.requireUrl());

        // Assert - Associate
        expect(post.authorUrl).toBe(bob.url);
        expect(post.relatedAuthor.loaded).toBe(false);
        expect(alice.posts).toHaveLength(0);

        await post.save();

        const freshAfterAssociate = await Post.findOrFail(post.requireUrl());

        expect(freshAfterAssociate.authorUrl).toBe(bob.url);

        // Arrange - Disassociate loaded
        await bob.loadRelation('posts');

        const bobsPost = bob.posts![0]!;

        bobsPost.relatedAuthor.attach(bob);

        // Act - Disassociate loaded
        bobsPost.relatedAuthor.disassociate();

        // Assert - Disassociate loaded
        expect(bobsPost.authorUrl).toBeUndefined();
        expect(bobsPost.author).toBeNull();
        expect(bob.posts).toHaveLength(0);

        // Arrange - Associate & disassociate unloaded
        const unloadedPost = await Post.findOrFail(post.requireUrl());

        expect(unloadedPost.relatedAuthor[MODEL_IN_OTHER_DOCUMENT_ID]).toBe(bob.url);

        unloadedPost.relatedAuthor.associate(alice.requireUrl());

        expect(unloadedPost.relatedAuthor[MODEL_IN_OTHER_DOCUMENT_ID]).toBeUndefined();

        // Act - Disassociate unloaded
        unloadedPost.relatedAuthor.disassociate();

        // Assert - Disassociate unloaded
        expect(unloadedPost.authorUrl).toBeUndefined();
        expect(unloadedPost.relatedAuthor.loaded).toBe(false);
        expect(unloadedPost.relatedAuthor.isEmpty()).toBe(true);
    });

    it('forgets related models when their foreign key is replaced', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const post = await Post.create({ title: 'Hello', authorUrl: alice.url });

        await post.loadRelation('author');

        // Act
        await post.update({ authorUrl: bob.url });

        // Assert
        const freshPost = await Post.findOrFail(post.url);

        expect(post.authorUrl).toEqual(bob.url);
        expect(freshPost.authorUrl).toEqual(bob.url);
        expect(post.isRelationLoaded('author')).toBe(false);
    });

    it('unloads empty relations when their foreign key is set', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const post = await Post.create({ title: 'Hello' });

        await post.loadRelation('author');

        // Act
        post.setAttribute('authorUrl', alice.url);

        // Assert
        expect(post.isRelationLoaded('author')).toBe(false);
    });

    it('keeps new related models when their url changes on save', async () => {
        // Arrange
        const movie = new ReviewedMovie({ title: 'Spiderman' });

        movie.mintUrl();

        const mintedUrl = movie.requireUrl();
        const mintedDocumentUrl = movie.requireDocumentUrl();
        const review = movie.relatedReview.attach({}, { mintUrl: true });
        const rating = review.relatedRating.attach({ ratingValue: 8 }, { mintUrl: true });

        engine.documents[mintedDocumentUrl] = {
            graph: { '@id': mintedDocumentUrl, '@type': 'http://www.w3.org/ns/ldp#Document' },
        };

        // Act
        await movie.save();

        // Assert
        expect(movie.url).not.toEqual(mintedUrl);
        expect(review.rating).toBe(rating);
        expect(review.reviewRatingUrl).toEqual(rating.url);
    });

    it('forgets related models when their foreign key is removed', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const post = await Post.create({ title: 'Hello', authorUrl: alice.url });

        await post.loadRelation('author');

        // Act
        await post.update({ authorUrl: undefined });

        // Assert
        const freshPost = await Post.findOrFail(post.url);

        expect(freshPost.authorUrl).toBeUndefined();
        expect(post.author).toBeNull();
    });

    it('removes related models without deleting them', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const post = await Post.create({ title: 'Hello', authorUrl: alice.url });

        await post.loadRelation('author');

        // Act
        await post.relatedAuthor.remove();

        // Assert
        const freshPost = await Post.findOrFail(post.requireUrl());
        const freshAlice = await User.find(alice.requireUrl());

        expect(post.author).toBeNull();
        expect(post.authorUrl).toBeUndefined();
        expect(freshPost.authorUrl).toBeUndefined();
        expect(freshAlice).not.toBeNull();
    });

    it('clears dangling foreign keys on remove and delete', async () => {
        // Arrange
        const post = await Post.create({ title: 'Orphan', authorUrl: 'https://example.com/missing#it' });

        await post.loadRelation('author');
        expect(post.author).toBeNull();

        // Act - Remove
        await post.relatedAuthor.remove();

        // Assert - Remove
        expect(post.authorUrl).toBeUndefined();
        expect((await Post.findOrFail(post.requireUrl())).authorUrl).toBeUndefined();

        // Arrange - Delete
        const secondPost = await Post.create({ title: 'Orphan 2', authorUrl: 'https://example.com/missing-2#it' });

        await secondPost.loadRelation('author');
        expect(secondPost.author).toBeNull();

        // Act - Delete
        await secondPost.relatedAuthor.delete();

        // Assert - Delete
        expect(secondPost.authorUrl).toBeUndefined();
        expect((await Post.findOrFail(secondPost.requireUrl())).authorUrl).toBeUndefined();
    });

    it('attaches models matching the foreign key without loading the relation', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const post = await Post.create({ title: 'Hello', authorUrl: alice.url });
        const unloadedPost = await Post.findOrFail(post.requireUrl());

        // Act
        unloadedPost.relatedAuthor.attach(alice);

        // Assert
        expect(unloadedPost.relatedAuthor.loaded).toBe(true);
        expect(unloadedPost.author).toBe(alice);
    });

    it('validates required foreign keys before mutating on detach, remove, and delete', async () => {
        // Arrange
        const RequiredAuthorPostSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Article'],
            fields: {
                title: z.string(),
                authorUrl: z.string(),
            },
            relations: {
                author: belongsToOne('User', 'authorUrl'),
            },
        });
        class RequiredAuthorPost extends RequiredAuthorPostSchema {}

        bootModels({ RequiredAuthorPost });

        const alice = await User.create({ name: 'Alice' });
        const post = await RequiredAuthorPost.create({ title: 'Hello', authorUrl: alice.requireUrl() });

        await post.loadRelation('author');

        // Act & Assert
        expect(() => post.relatedAuthor.detach()).toThrow(InvalidAttributeError);
        expect(post.author?.url).toBe(alice.url);
        expect(post.authorUrl).toBe(alice.url);

        await expect(post.relatedAuthor.remove()).rejects.toThrow(InvalidAttributeError);
        expect(post.author?.url).toBe(alice.url);

        await expect(post.relatedAuthor.delete()).rejects.toThrow(InvalidAttributeError);
        expect(post.author?.url).toBe(alice.url);
        expect(await User.find(alice.requireUrl())).not.toBeNull();

        // Act & Assert - Detaching dangling required key on parent marked for deletion does not throw
        const orphan = await RequiredAuthorPost.create({
            title: 'Orphan',
            authorUrl: 'https://example.com/missing#it',
        });

        await orphan.loadRelation('author');
        orphan.markForDeletion();

        expect(orphan.relatedAuthor.detach()).toBeNull();
        expect(orphan.authorUrl).toBe('https://example.com/missing#it');
    });
});
