import { fakeResourceUrl } from '@noeldemartin/testing';
import InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import { requireEngine, setEngine } from 'soukai-bis/engines/state';
import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { CRDT_RESOURCE } from 'soukai-bis/lib/internals/rdf';
import { bootModels } from 'soukai-bis/models/registry';
import { defineSchema } from 'soukai-bis/models/schema';
import type { ModelWithUrl } from 'soukai-bis/models/types';
import Movie from 'soukai-bis/testing/stubs/Movie';
import Post from 'soukai-bis/testing/stubs/Post';
import Rating from 'soukai-bis/testing/stubs/Rating';
import Review from 'soukai-bis/testing/stubs/Review';
import ReviewedMovie from 'soukai-bis/testing/stubs/ReviewedMovie';
import User from 'soukai-bis/testing/stubs/User';
import WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { tombstoneJsonLD } from 'soukai-bis/testing/utils/rdf';
import { describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';

import type HasOneRelation from './HasOneRelation';
import { hasOne } from './utils/fluent';
import { DETACHED_MODELS } from './utils/internals';

describe('HasOneRelation', () => {
    it('loads related model', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });
        const post = await Post.create({
            title: 'Hello World',
            authorUrl: user.url,
        });

        // Act
        await user.loadRelation('lastPost');

        // Assert
        expect(user.lastPost).toBeInstanceOf(Post);
        expect(user.lastPost?.url).toBe(post.url);
        expect(user.lastPost?.title).toBe('Hello World');
    });

    it('returns null when related model is missing', async () => {
        // Arrange
        const user = await User.create({ name: 'Bob' });

        // Act
        await user.loadRelation('lastPost');

        // Assert
        expect(user.lastPost).toBeNull();
    });

    it('attaches related models', () => {
        // Arrange
        const movieUrl = fakeResourceUrl();
        const movie = new Movie({ url: movieUrl, title: 'Spiderman' });
        const action = new WatchAction({ startTime: new Date(), objectUrl: movieUrl });

        // Act
        movie.relatedAction.attach(action);

        // Assert
        expect(movie.action).toBe(action);
        expect(action.objectUrl).toBe(movie.url);
    });

    it('saves related models for parents that do not exist yet', async () => {
        // Arrange
        const movieUrl = fakeResourceUrl();
        const movie = new Movie({ url: movieUrl, title: 'Spiderman' });
        const action = new WatchAction({ startTime: new Date() });

        // Act
        await movie.relatedAction.save(action);

        // Assert
        expect(movie.action).toBe(action);
        expect(action.objectUrl).toBe(movieUrl);
    });

    it('creates related models using same document', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });

        // Act
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Assert
        expect(action.objectUrl).toBe(movie.url);
        expect(action.objectUrl?.startsWith(movie.requireDocumentUrl())).toBe(true);
    });

    it('loads related model using same document', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });
        const freshMovie = new Movie({ url: movie.url, title: 'Spiderman' });
        freshMovie.setExists(true);

        // Act
        await freshMovie.loadRelation('action');

        // Assert
        expect(freshMovie.action).toBeInstanceOf(WatchAction);
        expect(freshMovie.action?.url).toBe(action.url);
    });

    it('reuses document models when loading related models using same document', async () => {
        // Arrange
        class MovieWithLastAction extends defineSchema(Movie, {
            relations: {
                lastAction: hasOne('WatchAction', 'objectUrl').usingSameDocument().autoload(false),
            },
        }) {}

        bootModels({ MovieWithLastAction });

        const movie = await MovieWithLastAction.create({ title: 'Spiderman' });

        await movie.relatedAction?.create({ startTime: new Date() });

        const freshMovie = await MovieWithLastAction.findOrFail(movie.url);
        const action = freshMovie.action;

        // Act
        await freshMovie.loadRelation('lastAction');

        // Assert
        expect(freshMovie.getRelation('lastAction').related).toBe(action);
    });

    it('detaches related models using same document', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach();

        const freshActionBeforeSave = await WatchAction.findOrFail(action.requireUrl());

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());
        const freshAction = await WatchAction.findOrFail(action.requireUrl());

        expect(movie.action).toBeNull();
        expect(action.objectUrl).toBeUndefined();
        expect(action.exists()).toBe(true);
        expect(freshActionBeforeSave.objectUrl).toEqual(movie.url);
        expect(freshMovie.action).toBeNull();
        expect(freshAction.objectUrl).toBeUndefined();
    });

    it('detaches and deletes related models using same document', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach({ delete: true });

        const isDirty = movie.isDirty();
        const freshActionBeforeSave = await WatchAction.find(action.requireUrl());

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());
        const freshAction = await WatchAction.find(action.requireUrl());

        expect(isDirty).toBe(true);
        expect(freshActionBeforeSave).not.toBeNull();
        expect(movie.action).toBeNull();
        expect(action.exists()).toBe(false);
        expect(action.tombstone).toBeDefined();
        expect(freshMovie.action).toBeNull();
        expect(freshAction).toBeNull();
    });

    it('removes metadata and operations of detached models deleted when saving', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date(2026, 0, 1) });

        await action.update({ startTime: new Date(2026, 0, 2) });

        // Act
        movie.relatedAction.detach({ delete: true });

        await movie.save();

        // Assert
        const document = await requireEngine().readDocument(movie.requireDocumentUrl());
        const actionResourceUrls = document
            .getQuads()
            .filter((quad) => quad.predicate.value === CRDT_RESOURCE && quad.object.value === action.url)
            .map((quad) => quad.subject.value);

        expect(action.operations).not.toHaveLength(0);
        expect(action.metadata?.exists()).toBe(false);
        expect(actionResourceUrls).toEqual([action.tombstone?.url]);
    });

    it('deletes detached models using same document when saving models marked for deletion', async () => {
        // Arrange
        const engine = new InMemoryEngine();

        setEngine(engine);

        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });
        const updateDocumentSpy = vi.spyOn(engine, 'updateDocument');
        const deleteDocumentSpy = vi.spyOn(engine, 'deleteDocument');

        // Act
        movie.relatedAction.detach({ delete: true });
        movie.markForDeletion();

        await movie.save();

        // Assert
        expect(deleteDocumentSpy).not.toHaveBeenCalled();
        expect(updateDocumentSpy).toHaveBeenCalledTimes(1);
        expect(movie.exists()).toBe(false);
        expect(action.exists()).toBe(false);
        await expect(engine.documents[movie.requireDocumentUrl()]?.graph).toEqualJsonLD({
            '@graph': [tombstoneJsonLD(action as ModelWithUrl<WatchAction>)],
        });
    });

    it('drops new related models when detached', async () => {
        // Arrange
        const movie = new Movie({ title: 'Spiderman' });
        const action = movie.relatedAction.attach({ startTime: new Date() });

        // Act
        movie.relatedAction.detach({ delete: true });

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        expect(action.exists()).toBe(false);
        expect(freshMovie.action).toBeNull();
    });

    it('detaches and deletes nested related models using same document', async () => {
        // Arrange
        const movie = await ReviewedMovie.create({ title: 'Spiderman' });
        const review = movie.relatedReview.attach({}, { mintUrl: true });
        const rating = review.relatedRating.attach({ ratingValue: 8 }, { mintUrl: true });

        await movie.save();

        // Act
        review.relatedRating.detach({ delete: true });
        movie.relatedReview.detach({ delete: true });

        await movie.save();

        // Assert
        const freshMovie = await ReviewedMovie.findOrFail(movie.requireUrl());

        expect(review.exists()).toBe(false);
        expect(rating.exists()).toBe(false);
        expect(freshMovie.review).toBeNull();
        expect(await Review.find(review.requireUrl())).toBeNull();
        expect(await Rating.find(rating.requireUrl())).toBeNull();
    });

    it('attaches detached models again', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach();
        movie.relatedAction.attach(action);

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        expect(movie.relatedAction[DETACHED_MODELS]).toEqual([]);
        expect(freshMovie.action?.url).toEqual(action.url);
    });

    it('attaches detached models marked for deletion again', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach({ delete: true });
        movie.relatedAction.attach(action);

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        expect(action.isMarkedForDeletion()).toBe(false);
        expect(action.exists()).toBe(true);
        expect(freshMovie.action?.url).toEqual(action.url);
    });

    it('attaches detached models marked for deletion again from inverse relations', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach({ delete: true });
        action.relatedMovie.attach(movie);

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        expect(action.isMarkedForDeletion()).toBe(false);
        expect(action.exists()).toBe(true);
        expect(movie.relatedAction[DETACHED_MODELS]).toEqual([]);
        expect(freshMovie.action?.url).toEqual(action.url);
    });

    it('ignores detached models deleted before saving', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        movie.relatedAction.detach();

        await action.delete();

        movie.title = 'Spider-Man';

        await movie.save();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());

        expect(action.exists()).toBe(false);
        expect(movie.relatedAction[DETACHED_MODELS]).toEqual([]);
        expect(freshMovie.title).toEqual('Spider-Man');
        expect(freshMovie.action).toBeNull();
    });

    it('returns null when trying to load from an unsaved parent using same document', async () => {
        // Arrange
        const movie = new Movie({ url: 'http://example.com/movie', title: 'Spiderman' });

        // Act
        const action = await movie.relatedAction.load();

        // Assert
        expect(action).toBeNull();
    });

    it('removes related model in another document without deleting it', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });
        const post = await Post.create({ title: 'Hello', authorUrl: user.url });

        await user.loadRelation('lastPost');

        // Act
        await user.relatedLastPost.remove();

        // Assert
        const freshPost = await Post.findOrFail(post.requireUrl());

        expect(user.lastPost).toBeNull();
        expect(freshPost.authorUrl).toBeUndefined();
    });

    it('removes related model in the same document without deleting it', async () => {
        // Arrange
        const movie = await Movie.create({ title: 'Spiderman' });
        const action = await movie.relatedAction.create({ startTime: new Date() });

        // Act
        await movie.relatedAction.remove();

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());
        const freshAction = await WatchAction.find(action.requireUrl());

        expect(movie.action).toBeNull();
        expect(freshMovie.action).toBeNull();
        expect(freshAction).not.toBeNull();
        expect(freshAction?.objectUrl).toBeUndefined();
    });

    it('skips saving unsaved models on remove', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });

        await user.loadRelation('lastPost');

        const unsavedPost = user.relatedLastPost.attach({ title: 'Draft' });

        // Act
        await user.relatedLastPost.remove();

        // Assert
        expect(user.lastPost).toBeNull();
        expect(unsavedPost.exists()).toBe(false);
        expect(unsavedPost.authorUrl).toBeUndefined();
    });

    it('validates required foreign keys before mutating on detach and remove', async () => {
        // Arrange
        const RequiredChildSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            fields: {
                parentUrl: z.string(),
            },
        });
        class RequiredChild extends RequiredChildSchema {}

        const RequiredParentSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                child: hasOne('RequiredChild' as any, 'parentUrl'),
            },
        });
        class RequiredParent extends RequiredParentSchema {
            declare public child: RequiredChild | undefined;
            declare public relatedChild: HasOneRelation<RequiredParent, RequiredChild, typeof RequiredChild>;
        }

        bootModels({ RequiredChild, RequiredParent });

        const parent = await RequiredParent.create();

        await parent.loadRelation('child');

        const child = await parent.relatedChild.create({});

        // Act & Assert
        expect(() => parent.relatedChild.detach()).toThrow(InvalidAttributeError);
        expect(parent.child).toBe(child);
        expect(child.parentUrl).toBe(parent.url);

        await expect(parent.relatedChild.remove()).rejects.toThrow(InvalidAttributeError);
        expect(parent.child).toBe(child);
    });

    it('loads related model matching array foreign key', async () => {
        // Arrange
        const OwnerSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Person'],
            fields: {
                name: z.string(),
                itemUrls: z.array(z.string()).default([]),
            },
        });
        class Owner extends OwnerSchema {}

        const OwnedItemSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            fields: {
                name: z.string(),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                owner: hasOne('Owner' as any, 'itemUrls'),
            },
        });
        class OwnedItem extends OwnedItemSchema {
            declare public owner: Owner | undefined;
            declare public relatedOwner: HasOneRelation<OwnedItem, Owner, typeof Owner>;
        }

        bootModels({ Owner, OwnedItem });

        const otherItem = await OwnedItem.create({ name: 'Other' });
        const item = await OwnedItem.create({ name: 'Target' });
        await Owner.create({ name: 'Bob', itemUrls: [otherItem.requireUrl()] });
        const alice = await Owner.create({ name: 'Alice', itemUrls: [otherItem.requireUrl(), item.requireUrl()] });

        // Act
        await item.loadRelation('owner');

        // Assert
        expect(item.owner).toBeInstanceOf(Owner);
        expect(item.owner?.url).toBe(alice.url);
    });

    it('loads related model matching array foreign key in the same document', async () => {
        // Arrange
        const SameDocOwnerSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Person'],
            fields: {
                name: z.string(),
                itemUrls: z.array(z.string()).default([]),
            },
        });
        class SameDocOwner extends SameDocOwnerSchema {}

        const SameDocOwnedItemSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            fields: {
                name: z.string(),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                owner: hasOne('SameDocOwner' as any, 'itemUrls').usingSameDocument(),
            },
        });
        class SameDocOwnedItem extends SameDocOwnedItemSchema {
            declare public owner: SameDocOwner | undefined;
            declare public relatedOwner: HasOneRelation<SameDocOwnedItem, SameDocOwner, typeof SameDocOwner>;
        }

        bootModels({ SameDocOwner, SameDocOwnedItem });

        const item = await SameDocOwnedItem.create({ name: 'Target' });
        const owner = await item.relatedOwner.create({ name: 'Alice', itemUrls: [fakeResourceUrl()] });

        // Act
        const foundItem = await SameDocOwnedItem.findOrFail(item.requireUrl());
        const reloadedOwner = await foundItem.loadRelation('owner');

        // Assert
        expect(foundItem.owner).toBeInstanceOf(SameDocOwner);
        expect(foundItem.owner?.url).toBe(owner.url);
        expect(reloadedOwner?.url).toBe(owner.url);
    });
});
