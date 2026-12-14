import RelationNotLoadedError from 'soukai-bis/errors/RelationNotLoadedError';
import { bootModels } from 'soukai-bis/models/registry';
import type BelongsToManyRelation from 'soukai-bis/models/relations/BelongsToManyRelation';
import type ContainsRelation from 'soukai-bis/models/relations/ContainsRelation';
import type HasManyRelation from 'soukai-bis/models/relations/HasManyRelation';
import type HasOneRelation from 'soukai-bis/models/relations/HasOneRelation';
import Blogger from 'soukai-bis/models/relations/testing/stubs/Blogger';
import { defineSchema } from 'soukai-bis/models/schema';
import type Movie from 'soukai-bis/testing/stubs/Movie';
import Post from 'soukai-bis/testing/stubs/Post';
import type PostsCollection from 'soukai-bis/testing/stubs/PostsCollection';
import type Review from 'soukai-bis/testing/stubs/Review';
import type Season from 'soukai-bis/testing/stubs/Season';
import type Show from 'soukai-bis/testing/stubs/Show';
import type User from 'soukai-bis/testing/stubs/User';
import type WatchAction from 'soukai-bis/testing/stubs/WatchAction';
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';
import { z } from 'zod';

import { DocumentContainsManyRelation, SingleModelRelation, hasMany } from './index';

describe('Relations', () => {
    it('loads has many relations from the parent container', async () => {
        // Arrange
        const blogger = await Blogger.create({ postsContainerUrl: 'https://alice.example/blog/' });
        const blogPost = await Post.createAt('https://alice.example/blog/', {
            title: 'In the blog',
            authorUrl: blogger.url,
        });

        await Post.createAt('https://alice.example/blog/', { title: 'Someone else', authorUrl: 'https://bob.example' });
        await Post.create({ title: 'In the default container', authorUrl: blogger.url });

        // Act
        await blogger.loadRelation('posts');
        await blogger.loadRelation('defaultPosts');

        // Assert
        expect(blogger.posts?.map((post) => post.url)).toEqual([blogPost.url]);
        expect(blogger.defaultPosts?.map((post) => post.title)).toEqual(['In the default container']);
    });

    it('loads has one relations from the parent container', async () => {
        // Arrange
        const blogger = await Blogger.create({ postsContainerUrl: 'https://alice.example/blog/' });
        const blogPost = await Post.createAt('https://alice.example/blog/', {
            title: 'In the blog',
            authorUrl: blogger.url,
        });

        // Act
        await blogger.loadRelation('lastPost');

        // Assert
        expect(blogger.lastPost?.url).toEqual(blogPost.url);
    });

    it('creates related models in the parent container', async () => {
        // Arrange
        const blogger = await Blogger.create({ postsContainerUrl: 'https://alice.example/blog/' });

        await blogger.loadRelation('posts');

        // Act
        const post = await blogger.relatedPosts.create({ title: 'In the blog' });
        const attachedPost = blogger.relatedPosts.attach({ title: 'Attached' }, { mintUrl: true });

        // Assert
        expect(post.url).toMatch(/^https:\/\/alice\.example\/blog\//);
        expect(attachedPost.url).toMatch(/^https:\/\/alice\.example\/blog\//);
    });

    it('throws RelationNotLoadedError when calling relation methods before loading', async () => {
        // Arrange
        const blogger = await Blogger.create({ postsContainerUrl: 'https://alice.example/blog/' });

        // Act
        let error: unknown;

        try {
            blogger.relatedPosts.detachAll();
        } catch (caught) {
            error = caught;
        }

        // Assert
        expect(error).toBeInstanceOf(RelationNotLoadedError);
        expect((error as RelationNotLoadedError).model).toBe(blogger);
        expect((error as RelationNotLoadedError).relation).toBe('posts');
    });

    it('falls back to the default container without a container url', async () => {
        // Arrange
        const blogger = await Blogger.create({});
        const post = await Post.create({ title: 'In the default container', authorUrl: blogger.url });

        // Act
        await blogger.loadRelation('posts');

        // Assert
        expect(blogger.posts?.map(({ url }) => url)).toEqual([post.url]);
    });

    it('loads relations from containers given by getters', async () => {
        // Arrange
        const blogger = await Blogger.create({ postsContainerUrl: 'https://alice.example/blog/' });
        const archivedPost = await Post.createAt('https://alice.example/blog/archive/', {
            title: 'Archived',
            authorUrl: blogger.url,
        });

        await Post.createAt('https://alice.example/blog/', { title: 'In the blog', authorUrl: blogger.url });

        // Act
        await blogger.loadRelation('archivedPosts');

        // Assert
        expect(blogger.archivedPosts?.map(({ url }) => url)).toEqual([archivedPost.url]);
    });

    it('infers relation instances from schema definitions', () => {
        expectTypeOf<User['relatedPosts']>().toExtend<HasManyRelation>();
        expectTypeOf<User['relatedPosts']['relatedClass']>().toEqualTypeOf<typeof Post>();
        expectTypeOf<User['relatedPosts']['parent']['name']>().toEqualTypeOf<string>();
        expectTypeOf<User['relatedLastPost']>().toExtend<HasOneRelation>();
        expectTypeOf<User['relatedLastPost']['related']>().toEqualTypeOf<Post | null | undefined>();
        expectTypeOf<User['relatedFriends']['relatedClass']>().toEqualTypeOf<typeof User>();
        expectTypeOf<Show['relatedSeasons']>().toExtend<BelongsToManyRelation>();
        expectTypeOf<Show['relatedSeasons']['relatedClass']>().toEqualTypeOf<typeof Season>();
        expectTypeOf<PostsCollection['relatedPosts']>().toExtend<ContainsRelation>();
        expectTypeOf<PostsCollection['relatedPosts']['relatedClass']>().toEqualTypeOf<typeof Post>();
        expectTypeOf<Post['relatedCollection']['related']>().toEqualTypeOf<PostsCollection | null | undefined>();
    });

    it('supports overriding relation instances manually', () => {
        expectTypeOf<Review['relatedRating']['parent']>().toEqualTypeOf<Review>();
        expectTypeOf<Movie['relatedAction']>().toEqualTypeOf<
            HasOneRelation<Movie, WatchAction, typeof WatchAction, 'objectUrl'>
        >();
    });

    it('exports SingleModelRelation and DocumentContainsManyRelation', () => {
        expect(SingleModelRelation).toBeDefined();
        expect(DocumentContainsManyRelation).toBeDefined();
    });

    it('forwards RelationLoadOptions in Model.loadRelation and Model.loadRelationIfUnloaded', async () => {
        // Arrange
        const SoftChildSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            history: true,
            timestamps: true,
            fields: {
                name: z.string(),
                parentUrl: z.string().optional(),
            },
        });
        class SoftChild extends SoftChildSchema {}

        const SoftParentSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            fields: { name: z.string() },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                children: hasMany('SoftChild' as any, 'parentUrl'),
            },
        });
        class SoftParent extends SoftParentSchema {
            declare public children: SoftChild[] | undefined;
            declare public relatedChildren: HasManyRelation<SoftParent, SoftChild, typeof SoftChild>;
        }

        bootModels({ SoftChild, SoftParent });
        SoftChild.useSoftDeletes();

        const parent = await SoftParent.create({ name: 'Parent' });
        const active = await SoftChild.create({ name: 'Active', parentUrl: parent.url });
        const deleted = await SoftChild.create({ name: 'Deleted', parentUrl: parent.url });

        await deleted.softDelete();

        // Act & Assert - Load unloaded
        const loadedWithDeleted = await parent.loadRelationIfUnloaded('children', { includeSoftDeleted: true });

        expect(loadedWithDeleted.map((child) => child.url)).toEqual(expect.arrayContaining([active.url, deleted.url]));

        // Act & Assert - Reload
        const loadedActiveOnly = await parent.loadRelation('children', { includeSoftDeleted: false });

        expect(loadedActiveOnly.map((child) => child.url)).toEqual([active.url]);

        // Act & Assert - Load already loaded
        const stillActiveOnly = await parent.loadRelationIfUnloaded('children', { includeSoftDeleted: true });

        expect(stillActiveOnly.map((child) => child.url)).toEqual([active.url]);
    });
});
