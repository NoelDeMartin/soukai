import { required } from '@noeldemartin/utils';
import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { bootModels } from 'soukai-bis/models/registry';
import { defineSchema } from 'soukai-bis/models/schema';
import type { ModelWithTimestamps, ModelWithUrl } from 'soukai-bis/models/types';
import Post from 'soukai-bis/testing/stubs/Post';
import User from 'soukai-bis/testing/stubs/User';
import { engine } from 'soukai-bis/testing/utils/engines';
import { metadataJsonLD } from 'soukai-bis/testing/utils/rdf';
import { describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';

import type HasManyRelation from './HasManyRelation';
import { hasMany } from './utils/fluent';

describe('HasManyRelation', () => {
    it('moves related models by replacing their foreign key', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });

        await Post.create({ title: 'Hello', authorUrl: alice.url });
        await alice.loadRelation('posts');
        await bob.loadRelation('posts');

        const post = required(alice.posts?.[0]);

        // Act
        await post.update({ authorUrl: bob.url });

        // Assert
        const freshPost = await Post.findOrFail(post.requireUrl());

        expect(freshPost.authorUrl).toEqual(bob.url);
        expect(alice.posts).toEqual([]);
    });

    it('creates related models', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        await alice.loadRelationIfUnloaded('posts');

        // Act
        const post = await alice.relatedPosts.create({ title: 'Hello World' });

        // Assert
        expect(alice?.posts).toHaveLength(1);
        expect(alice?.posts?.[0]?.url).toEqual(post.url);

        await expect(engine.documents[post.requireDocumentUrl()]?.graph).toEqualJsonLD({
            '@graph': [
                {
                    '@id': post.url,
                    '@type': 'https://schema.org/Article',
                    'https://schema.org/name': 'Hello World',
                    'https://schema.org/author': [{ '@id': alice.url }],
                },
                metadataJsonLD(post as ModelWithUrl<Post> & ModelWithTimestamps<Post>),
            ],
        });
    });

    it('creates related models without loading the relation', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        // Act
        const post = await alice.relatedPosts.create({ title: 'Hello World' });

        // Assert
        expect(alice.relatedPosts.loaded).toBe(false);
        expect(post.exists()).toBe(true);
        expect(post.authorUrl).toEqual(alice.url);
        expect(post.author).toBe(alice);

        const freshPost = await Post.findOrFail(post.requireUrl());

        expect(freshPost.authorUrl).toEqual(alice.url);
    });

    it('creates related models without loading the relation in models read from documents', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const firstPost = await Post.create({ title: 'First', authorUrl: alice.url });
        const freshAlice = await User.findOrFail(alice.requireUrl());

        // Act
        const secondPost = await freshAlice.relatedPosts.create({ title: 'Second' });

        // Assert
        expect(freshAlice.relatedPosts.loaded).toBe(false);

        await freshAlice.loadRelation('posts');

        expect(freshAlice.posts).toHaveLength(2);
        expect(freshAlice.posts?.map((post) => post.url)).toEqual(
            expect.arrayContaining([firstPost.url, secondPost.url]),
        );
    });

    it('detaches related models from other documents', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        await alice.loadRelationIfUnloaded('posts');

        const post = await alice.relatedPosts.create({ title: 'Hello World' });

        // Act
        alice.relatedPosts.detach(post);

        await alice.save();

        const freshPostBeforeSave = await Post.findOrFail(post.requireUrl());

        await post.save();

        // Assert
        const freshPost = await Post.findOrFail(post.requireUrl());

        expect(alice.posts).toHaveLength(0);
        expect(freshPostBeforeSave.authorUrl).toEqual(alice.url);
        expect(freshPost.authorUrl).toBeUndefined();
    });

    it('detaches and deletes related models from other documents', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        await alice.loadRelationIfUnloaded('posts');

        const post = await alice.relatedPosts.create({ title: 'Hello World' });

        // Act
        alice.relatedPosts.detach(post, { delete: true });

        await post.save();

        // Assert
        expect(alice.posts).toHaveLength(0);
        expect(post.exists()).toBe(false);
        expect(engine.documents[post.requireDocumentUrl()]).toBeUndefined();
    });

    it('deletes related models from other documents', async () => {
        // Arrange
        let updatedCount = 0;
        const alice = await User.create({ name: 'Alice' });

        await alice.loadRelationIfUnloaded('posts');

        const post = await alice.relatedPosts.create({ title: 'Hello World' });

        User.on('updated', () => updatedCount++);

        // Act
        await alice.relatedPosts.delete(post);

        // Assert
        expect(alice.posts).toHaveLength(0);
        expect(post.exists()).toBe(false);
        expect(post.isMarkedForDeletion()).toBe(false);
        expect(engine.documents[post.requireDocumentUrl()]).toBeUndefined();
        expect(updatedCount).toBe(1);
    });

    it('supports bulk create, remove, removeAll, and deleteAll', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        await alice.loadRelation('posts');

        // Act - Bulk create
        const [first, second] = await alice.relatedPosts.create([{ title: 'First' }, { title: 'Second' }]);

        // Assert - Bulk create
        expect(alice.posts).toHaveLength(2);

        // Arrange - Remove unsaved
        const draft = alice.relatedPosts.attach({ title: 'Draft' });

        // Act - Remove unsaved
        await alice.relatedPosts.remove(draft);

        // Assert - Remove unsaved
        expect(draft.exists()).toBe(false);
        expect(alice.posts).toHaveLength(2);

        // Act - Remove by URL
        await alice.relatedPosts.remove(first!.requireUrl());

        // Assert - Remove by URL
        const freshFirst = await Post.findOrFail(first!.requireUrl());

        expect(alice.posts).toHaveLength(1);
        expect(freshFirst.authorUrl).toBeUndefined();

        // Act - Remove all
        await alice.relatedPosts.removeAll();

        // Assert - Remove all
        const freshSecond = await Post.findOrFail(second!.requireUrl());

        expect(alice.posts).toHaveLength(0);
        expect(freshSecond.authorUrl).toBeUndefined();

        // Arrange - Delete all
        const [third, fourth] = await alice.relatedPosts.create([{ title: 'Third' }, { title: 'Fourth' }]);

        // Act - Delete all
        await alice.relatedPosts.deleteAll();

        // Assert - Delete all
        expect(alice.posts).toHaveLength(0);
        expect(await Post.find(third!.requireUrl())).toBeNull();
        expect(await Post.find(fourth!.requireUrl())).toBeNull();
    });

    it('batches parent saves for usingSameDocument() and decides remove() per model', async () => {
        // Arrange
        const ItemSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Thing'],
            fields: {
                name: z.string(),
                listUrl: z.string().optional(),
            },
        });
        class Item extends ItemSchema {}

        const ItemListSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['ItemList'],
            fields: {
                name: z.string(),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                items: hasMany('Item' as any, 'listUrl').usingSameDocument(),
            },
        });
        class ItemList extends ItemListSchema {
            declare public items: Item[] | undefined;
            declare public relatedItems: HasManyRelation<ItemList, Item, typeof Item>;
        }

        bootModels({ Item, ItemList });

        const list = await ItemList.create({ name: 'Groceries' });
        const saveSpy = vi.spyOn(list, 'save');

        // Act - Bulk create
        const [apples, bananas] = await list.relatedItems.create([{ name: 'Apples' }, { name: 'Bananas' }]);

        // Assert - Bulk create
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(list.items).toHaveLength(2);

        // Act - Remove
        await list.relatedItems.remove(apples!);

        // Assert - Remove
        const freshList = await ItemList.findOrFail(list.requireUrl());
        const freshApples = await Item.find(apples!.requireUrl());

        expect(freshList.items).toHaveLength(1);
        expect(freshList.items?.[0]?.url).toBe(bananas!.url);
        expect(freshApples).not.toBeNull();
        expect(freshApples?.listUrl).toBeUndefined();

        // Arrange - Reload with unsaved drafts
        await freshList.loadRelation('items');

        const draft = freshList.relatedItems.attach({ name: 'Oranges' });

        // Act - Reload with unsaved drafts
        await freshList.loadRelation('items');

        // Assert - Reload with unsaved drafts
        expect(freshList.items).toContain(draft);
    });

    it('validates required foreign keys before mutating on detach and remove', async () => {
        // Arrange
        const RequiredPostSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Article'],
            fields: {
                title: z.string(),
                authorUrl: z.string(),
            },
        });
        class RequiredPost extends RequiredPostSchema {}

        const AuthorSchema = defineSchema({
            rdfContexts: { default: 'http://xmlns.com/foaf/0.1/' },
            rdfClasses: ['Person'],
            fields: { name: z.string() },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                posts: hasMany('RequiredPost' as any, 'authorUrl'),
            },
        });
        class Author extends AuthorSchema {
            declare public posts: RequiredPost[] | undefined;
            declare public relatedPosts: HasManyRelation<Author, RequiredPost, typeof RequiredPost>;
        }

        bootModels({ RequiredPost, Author });

        const author = await Author.create({ name: 'Alice' });

        await author.relatedPosts.create({ title: 'Hello' });
        await author.loadRelation('posts');

        const loadedPost = author.posts![0]!;

        // Act & Assert
        expect(() => author.relatedPosts.detach(loadedPost)).toThrow(InvalidAttributeError);
        expect(author.posts).toHaveLength(1);
        expect(loadedPost.authorUrl).toBe(author.url);

        await expect(author.relatedPosts.remove(loadedPost)).rejects.toThrow(InvalidAttributeError);
        expect(author.posts).toHaveLength(1);
    });

    it('loads related models matching array foreign key', async () => {
        // Arrange
        const TaggedPostSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Article'],
            fields: {
                title: z.string(),
                tagUrls: z.array(z.string()).default([]),
            },
        });
        class TaggedPost extends TaggedPostSchema {}

        const TagSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['DefinedTerm'],
            fields: {
                name: z.string(),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                posts: hasMany('TaggedPost' as any, 'tagUrls'),
            },
        });
        class Tag extends TagSchema {
            declare public posts: TaggedPost[] | undefined;
            declare public relatedPosts: HasManyRelation<Tag, TaggedPost, typeof TaggedPost>;
        }

        bootModels({ TaggedPost, Tag });

        const solidTag = await Tag.create({ name: 'Solid' });
        const rdfTag = await Tag.create({ name: 'RDF' });
        const firstPost = await TaggedPost.create({
            title: 'Intro to Solid',
            tagUrls: [solidTag.requireUrl(), rdfTag.requireUrl()],
        });
        const secondPost = await TaggedPost.create({
            title: 'Solid Apps',
            tagUrls: [solidTag.requireUrl()],
        });
        await TaggedPost.create({
            title: 'RDF Primer',
            tagUrls: [rdfTag.requireUrl()],
        });

        // Act
        await solidTag.loadRelation('posts');

        // Assert
        expect(solidTag.posts).toHaveLength(2);
        expect(solidTag.posts?.map((post) => post.url)).toEqual(
            expect.arrayContaining([firstPost.url, secondPost.url]),
        );
    });

    it('loads related models matching array foreign key in the same document', async () => {
        // Arrange
        const SameDocTaggedPostSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['Article'],
            fields: {
                title: z.string(),
                tagUrls: z.array(z.string()).default([]),
            },
        });
        class SameDocTaggedPost extends SameDocTaggedPostSchema {}

        const SameDocTagSchema = defineSchema({
            rdfContexts: { default: 'https://schema.org/' },
            rdfClasses: ['DefinedTerm'],
            fields: {
                name: z.string(),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                posts: hasMany('SameDocTaggedPost' as any, 'tagUrls').usingSameDocument(),
            },
        });
        class SameDocTag extends SameDocTagSchema {
            declare public posts: SameDocTaggedPost[] | undefined;
            declare public relatedPosts: HasManyRelation<SameDocTag, SameDocTaggedPost, typeof SameDocTaggedPost>;
        }

        bootModels({ SameDocTaggedPost, SameDocTag });

        const tag = await SameDocTag.create({ name: 'Solid' });
        const [firstPost, secondPost] = await tag.relatedPosts.create([
            { title: 'Intro to Solid' },
            { title: 'Solid Apps' },
        ]);

        // Act
        const foundTag = await SameDocTag.findOrFail(tag.requireUrl());
        const reloadedPosts = await foundTag.loadRelation('posts');

        // Assert
        expect(foundTag.posts).toHaveLength(2);
        expect(foundTag.posts?.map((post) => post.url)).toEqual(
            expect.arrayContaining([firstPost!.url, secondPost!.url]),
        );
        expect(reloadedPosts.map((post) => post.url)).toEqual(
            expect.arrayContaining([firstPost!.url, secondPost!.url]),
        );
    });
});
