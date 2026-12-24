import { FakeServer, fakeDocumentUrl, fakeResourceUrl } from '@noeldemartin/testing';
import SolidEngine from 'soukai-bis/engines/SolidEngine';
import { setEngine } from 'soukai-bis/engines/state';
import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { bootModels } from 'soukai-bis/models/registry';
import { defineSchema } from 'soukai-bis/models/schema';
import type { ModelWithTimestamps, ModelWithUrl } from 'soukai-bis/models/types';
import InverseSeason from 'soukai-bis/testing/stubs/InverseSeason';
import Season from 'soukai-bis/testing/stubs/Season';
import Show from 'soukai-bis/testing/stubs/Show';
import User from 'soukai-bis/testing/stubs/User';
import { engine } from 'soukai-bis/testing/utils/engines';
import { metadataJsonLD } from 'soukai-bis/testing/utils/rdf';
import { describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';

import type BelongsToManyRelation from './BelongsToManyRelation';
import { belongsToMany } from './utils/fluent';

describe('BelongsToManyRelation', () => {
    it('forgets related models when their foreign keys are removed', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const user = await User.create({ name: 'Charlie', friendUrls: [alice.url, bob.url] });

        await user.loadRelation('friends');

        // Act
        await user.update({ friendUrls: [bob.url] });

        // Assert
        const freshUser = await User.findOrFail(user.url);

        expect(freshUser.friendUrls).toEqual([bob.url]);
        expect(user.friends?.map(({ url }) => url)).toEqual([bob.url]);
    });

    it('initializes empty relations', async () => {
        // Arrange
        const bob = await User.create({ name: 'Bob' });

        // Act
        const user = await User.find(bob.url);

        // Assert
        expect(user?.relatedFriends.loaded).toBe(true);
        expect(user?.relatedFriends.isEmpty()).toBe(true);
        expect(user?.friends).toHaveLength(0);
    });

    it("doesn't initialize non-empty relations", async () => {
        // Arrange
        const alice = await User.create({ name: 'Bob' });
        const bob = await User.create({ name: 'Bob', friendUrls: [alice.url] });

        // Act
        const user = await User.find(bob.url);

        // Assert
        expect(user?.relatedFriends.loaded).toBe(false);
        expect(user?.relatedFriends.isEmpty()).toBe(false);
        expect(user?.friends).toBeUndefined();
    });

    it('creates related models', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        // Act
        const bob = await alice.relatedFriends.create({ name: 'Bob' });

        // Assert
        expect(alice?.friendUrls).toContain(bob.url);
        expect(alice?.friends).toHaveLength(1);
        expect(alice?.friends?.[0]?.url).toEqual(bob.url);

        await expect(engine.documents[alice.requireDocumentUrl()]?.graph).toEqualJsonLD({
            '@graph': [
                {
                    '@id': alice.url,
                    '@type': 'http://xmlns.com/foaf/0.1/Person',
                    'http://xmlns.com/foaf/0.1/name': 'Alice',
                    'http://xmlns.com/foaf/0.1/knows': [{ '@id': bob.url }],
                },
                metadataJsonLD(alice as ModelWithUrl<User> & ModelWithTimestamps<User>),
            ],
        });
    });

    it('sets inverse relationships', async () => {
        // Act
        const season = await InverseSeason.create({ name: 'Season 1' });
        const episode = await season.relatedEpisodes.create({ name: 'Episode 1' });

        // Assert
        expect(season.episodeUrls).toEqual([episode.url]);
        expect(episode.season).toBe(season);
        expect(episode.getDocumentUrl()).toBe(season.getDocumentUrl() + '-episode');

        const freshSeason = await season.fresh();

        expect(freshSeason.episodeUrls).toEqual([episode.url]);
    });

    it('clears inverse relationships when foreign keys are removed', async () => {
        // Arrange
        const season = await InverseSeason.create({ name: 'Season 1' });
        const episode = await season.relatedEpisodes.create({ name: 'Episode 1' });

        // Act
        season.setAttribute('episodeUrls', []);

        // Assert
        expect(season.episodes).toEqual([]);
        expect(episode.season).toBeNull();
    });

    it('loads documents models', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const showUrl = fakeResourceUrl({ documentUrl, hash: 'show' });
        const seasonUrl = fakeResourceUrl({ documentUrl, hash: 'season' });

        FakeServer.respondOnce(
            documentUrl,
            `
                @prefix schema: <https://schema.org/> .

                <${showUrl}>
                    a schema:TVSeries ;
                    schema:name "House M.D." ;
                    schema:containsSeason <${seasonUrl}> .

                <${seasonUrl}> a schema:TVSeason .
            `,
        );

        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        // Act
        const show = await Show.find(showUrl);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);

        expect(show).not.toBeNull();
        expect(show?.seasons).toHaveLength(1);
        expect(show?.seasons?.[0]?.show?.name).toEqual('House M.D.');
    });

    it("doesn't autoload document models when disabled", async () => {
        // Arrange
        class LazyShow extends defineSchema(Show, {
            relations: {
                seasons: belongsToMany('Season', 'seasonUrls').usingSameDocument().autoload(false),
            },
        }) {}

        const documentUrl = fakeDocumentUrl();
        const showUrl = fakeResourceUrl({ documentUrl, hash: 'show' });
        const seasonUrl = fakeResourceUrl({ documentUrl, hash: 'season' });

        bootModels({ LazyShow });

        FakeServer.respond(
            documentUrl,
            `
                @prefix schema: <https://schema.org/> .

                <${showUrl}>
                    a schema:TVSeries ;
                    schema:name "House M.D." ;
                    schema:containsSeason <${seasonUrl}> .

                <${seasonUrl}> a schema:TVSeason .
            `,
        );

        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        // Act
        const show = await LazyShow.findOrFail(showUrl);
        const isLoadedByDefault = show.isRelationLoaded('seasons');

        await show.loadRelation('seasons');

        // Assert
        expect(isLoadedByDefault).toBe(false);
        expect(show.seasons).toHaveLength(1);
        expect(show.seasons?.[0]?.url).toEqual(seasonUrl);
    });

    it('detaches related models using same document', async () => {
        // Arrange
        const show = await Show.create({ name: 'House M.D.' });
        const firstSeason = await show.relatedSeasons.create({});
        const secondSeason = await show.relatedSeasons.create({});

        // Act
        show.relatedSeasons.detach(firstSeason, { delete: true });

        await show.save();

        // Assert
        const freshShow = await Show.findOrFail(show.requireUrl());
        const freshFirstSeason = await Season.find(firstSeason.requireUrl());

        expect(show.seasonUrls).toEqual([secondSeason.url]);
        expect(firstSeason.exists()).toBe(false);
        expect(freshShow.seasonUrls).toEqual([secondSeason.url]);
        expect(freshShow.seasons).toHaveLength(1);
        expect(freshShow.seasons?.[0]?.url).toEqual(secondSeason.url);
        expect(freshFirstSeason).toBeNull();
    });

    it('deletes related models using same document', async () => {
        // Arrange
        const show = await Show.create({ name: 'House M.D.' });
        const firstSeason = await show.relatedSeasons.create({});
        const secondSeason = await show.relatedSeasons.create({});
        const thirdSeason = await show.relatedSeasons.create({});
        const updateDocumentSpy = vi.spyOn(engine, 'updateDocument');
        const deleteDocumentSpy = vi.spyOn(engine, 'deleteDocument');

        // Act
        await show.relatedSeasons.delete([firstSeason, secondSeason]);

        // Assert
        const freshShow = await Show.findOrFail(show.requireUrl());

        expect(updateDocumentSpy).toHaveBeenCalledTimes(1);
        expect(deleteDocumentSpy).not.toHaveBeenCalled();
        expect(firstSeason.exists()).toBe(false);
        expect(secondSeason.exists()).toBe(false);
        expect(show.seasonUrls).toEqual([thirdSeason.url]);
        expect(show.seasons).toEqual([thirdSeason]);
        expect(freshShow.seasonUrls).toEqual([thirdSeason.url]);
        expect(await Season.find(firstSeason.requireUrl())).toBeNull();
        expect(await Season.find(secondSeason.requireUrl())).toBeNull();
    });

    it('deletes detached models using same document when deleting', async () => {
        // Arrange
        const deletedUrls: string[] = [];
        const show = await Show.create({ name: 'House M.D.' });
        const firstSeason = await show.relatedSeasons.create({});
        const secondSeason = await show.relatedSeasons.create({});
        const updateDocumentSpy = vi.spyOn(engine, 'updateDocument');
        const deleteDocumentSpy = vi.spyOn(engine, 'deleteDocument');

        Show.on('deleted', ({ model }) => deletedUrls.push(model.requireUrl()));
        Season.on('deleted', ({ model }) => deletedUrls.push(model.requireUrl()));

        // Act
        show.relatedSeasons.detach([firstSeason, secondSeason], { delete: true });

        await show.delete();

        // Assert
        expect(updateDocumentSpy).not.toHaveBeenCalled();
        expect(deleteDocumentSpy).toHaveBeenCalledTimes(1);
        expect(deleteDocumentSpy).toHaveBeenCalledWith(show.requireDocumentUrl());
        expect(engine.documents[show.requireDocumentUrl()]).toBeUndefined();
        expect(show.exists()).toBe(false);
        expect(firstSeason.exists()).toBe(false);
        expect(secondSeason.exists()).toBe(false);
        expect(deletedUrls).toHaveLength(3);
        expect(deletedUrls).toEqual(expect.arrayContaining([show.url, firstSeason.url, secondSeason.url]));
    });

    it('sets foreign attributes after save', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = alice.relatedFriends.attach({ name: 'Bob' });

        // Act
        await bob.save();

        // Assert
        expect(alice.isDirty()).toBe(true);
        expect(alice.friendUrls).toContain(bob.url);
        expect(alice.friends).toHaveLength(1);
        expect(alice.friends?.[0]?.url).toEqual(bob.url);
    });

    it("doesn't set foreign attributes after save for detached models", async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = alice.relatedFriends.attach({ name: 'Bob' });

        // Act
        alice.relatedFriends.detach(bob);

        await bob.save();

        // Assert
        expect(alice.isDirty()).toBe(false);
        expect(alice.friendUrls ?? []).not.toContain(bob.url);
        expect(alice.friends).toEqual([]);
    });

    it('associates and disassociates URLs without discarding loaded models', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const charlie = await User.create({ name: 'Charlie' });

        await alice.loadRelation('friends');

        const unsavedDave = alice.relatedFriends.attach({ name: 'Dave' });

        // Act - Associate
        alice.relatedFriends.associate([bob.requireUrl(), charlie.requireUrl()]);

        // Assert - Associate
        expect(alice.relatedFriends.loaded).toBe(true);
        expect(alice.friends).toContain(unsavedDave);
        expect(alice.friendUrls).toEqual([bob.url, charlie.url]);

        // Arrange - Disassociate
        await alice.save();
        await alice.loadRelation('friends');

        // Act - Disassociate
        alice.relatedFriends.disassociate(bob.requireUrl());

        // Assert - Disassociate
        expect(alice.friendUrls).toEqual([charlie.url]);
        expect(alice.friends).toContain(unsavedDave);
        expect(alice.friends?.map((friend) => friend.url).filter(Boolean)).toEqual([charlie.url]);
    });

    it('tracks pending unsaved models on unloaded non-same-document relations', async () => {
        // Arrange
        const bob = await User.create({ name: 'Bob' });
        const alice = await User.create({ name: 'Alice', friendUrls: [bob.requireUrl()] });
        const freshAlice = await User.findOrFail(alice.requireUrl());

        expect(freshAlice.relatedFriends.loaded).toBe(false);

        // Act - Attach
        const charlie = freshAlice.relatedFriends.attach({ name: 'Charlie' });

        // Assert - Attach
        expect(freshAlice.relatedFriends.loaded).toBe(false);
        expect(freshAlice.relatedFriends.isRelated(charlie)).toBe(true);

        // Act - Load
        await freshAlice.loadRelation('friends');

        // Assert - Load
        expect(freshAlice.friends).toHaveLength(2);
        expect(freshAlice.friends).toContain(charlie);

        // Act - Save
        await charlie.save();

        // Assert - Save
        expect(freshAlice.friendUrls).toContain(charlie.url);

        // Arrange - Reload with unsaved drafts
        const dave = freshAlice.relatedFriends.attach({ name: 'Dave' });

        // Act - Reload with unsaved drafts
        await freshAlice.loadRelation('friends');

        // Assert - Reload with unsaved drafts
        expect(freshAlice.friends).toContain(dave);

        // Act - Save reloaded drafts
        await dave.save();

        // Assert - Save reloaded drafts
        expect(freshAlice.friendUrls).toContain(dave.url);
    });

    it('forgets pending models on unload, detach, and save', async () => {
        // Arrange
        const bob = await User.create({ name: 'Bob' });
        const { url } = await User.create({ name: 'Alice', friendUrls: [bob.requireUrl()] });
        const alice = await User.findOrFail(url);
        const dave = alice.relatedFriends.attach({ name: 'Dave' });

        expect(alice.relatedFriends.isRelated(dave)).toBe(true);

        // Act - Unload
        alice.relatedFriends.unload();

        // Assert - Unload
        expect(alice.relatedFriends.isRelated(dave)).toBe(false);

        // Arrange - Detach
        const eve = alice.relatedFriends.attach({ name: 'Eve' });

        // Act - Detach
        const detached = alice.relatedFriends.detach(eve);

        // Assert - Detach
        expect(detached).toEqual([eve]);
        expect(alice.relatedFriends.isRelated(eve)).toBe(false);

        // Arrange - Load after deleting
        const freshAlice = await User.findOrFail(url);
        const frank = await freshAlice.relatedFriends.create({ name: 'Frank' });

        await frank.delete();

        // Act - Load after deleting
        await freshAlice.loadRelation('friends');

        // Assert - Load after deleting
        expect(freshAlice.friends?.map((friend) => friend.url)).toEqual([bob.url]);
    });

    it('removes associated URLs on loaded relations via remove() and removeAll()', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const charlie = await User.create({ name: 'Charlie' });

        await alice.loadRelation('friends');

        alice.relatedFriends.associate([bob.requireUrl(), charlie.requireUrl()]);

        // Act - Detach associated URL
        alice.relatedFriends.detach(bob.requireUrl());

        // Assert - Detach associated URL
        expect(alice.friendUrls).toEqual([charlie.url]);

        // Arrange - Remove
        alice.relatedFriends.associate(bob.requireUrl());

        // Act - Remove
        await alice.relatedFriends.remove(bob.requireUrl());

        // Assert - Remove
        expect(alice.friendUrls).toEqual([charlie.url]);
        expect((await User.findOrFail(alice.requireUrl())).friendUrls).toEqual([charlie.url]);

        // Act - Remove all
        await alice.relatedFriends.removeAll();

        // Assert - Remove all
        expect(alice.friendUrls).toEqual([]);
        expect((await User.findOrFail(alice.requireUrl())).friendUrls).toBeUndefined();
    });

    it('deletes associated URLs on loaded relations via delete() and deleteAll()', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const charlie = await User.create({ name: 'Charlie' });

        await alice.loadRelation('friends');

        alice.relatedFriends.associate([bob.requireUrl(), charlie.requireUrl()]);

        // Act - Delete single associated URL
        await alice.relatedFriends.delete(bob.requireUrl());

        // Assert - Delete single associated URL
        expect(alice.friendUrls).toEqual([charlie.url]);
        expect(await User.find(bob.requireUrl())).toBeNull();
        expect((await User.findOrFail(alice.requireUrl())).friendUrls).toEqual([charlie.url]);

        // Act - Delete all remaining associated URLs
        await alice.relatedFriends.deleteAll();

        // Assert - Delete all
        expect(alice.friendUrls).toEqual([]);
        expect(await User.find(charlie.requireUrl())).toBeNull();
        expect((await User.findOrFail(alice.requireUrl())).friendUrls).toBeUndefined();
    });

    it('keeps foreign keys of already soft-deleted models on delete() and deleteAll()', async () => {
        // Arrange
        const SoftFriendSchema = defineSchema({
            rdfContexts: { default: 'http://xmlns.com/foaf/0.1/' },
            rdfClasses: ['Person'],
            history: true,
            timestamps: true,
            fields: { name: z.string() },
        });
        class SoftFriend extends SoftFriendSchema {}

        const SoftGroupSchema = defineSchema({
            rdfContexts: { default: 'http://xmlns.com/foaf/0.1/' },
            rdfClasses: ['Group'],
            fields: {
                memberUrls: z.array(z.string()).default([]),
            },
            relations: {
                // oxlint-disable-next-line typescript/no-explicit-any
                members: belongsToMany('SoftFriend' as any, 'memberUrls'),
            },
        });
        class SoftGroup extends SoftGroupSchema {
            declare public members: SoftFriend[] | undefined;
            declare public relatedMembers: BelongsToManyRelation<SoftGroup, SoftFriend, typeof SoftFriend>;
        }

        bootModels({ SoftFriend, SoftGroup });
        SoftFriend.useSoftDeletes();

        const first = await SoftFriend.create({ name: 'First' });
        const second = await SoftFriend.create({ name: 'Second' });
        const group = await SoftGroup.create({ memberUrls: [first.requireUrl(), second.requireUrl()] });

        await group.loadRelation('members');
        await group.relatedMembers.deleteAll();

        expect(group.memberUrls).toEqual([first.url, second.url]);

        // Act - Reload parent, load relation (now empty), and call delete(url) and deleteAll()
        const freshGroup = await SoftGroup.findOrFail(group.requireUrl());

        await freshGroup.loadRelation('members');
        expect(freshGroup.members).toEqual([]);

        await freshGroup.relatedMembers.delete(first.requireUrl());
        await freshGroup.relatedMembers.deleteAll();

        // Assert - Both foreign keys are preserved in memory and storage
        expect(freshGroup.memberUrls).toEqual([first.url, second.url]);
        expect((await SoftGroup.findOrFail(group.requireUrl())).memberUrls).toEqual([first.url, second.url]);
    });

    it('saves the parent once on bulk create', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const saveSpy = vi.spyOn(alice, 'save');

        // Act
        const created = await alice.relatedFriends.create([{ name: 'Bob' }, { name: 'Charlie' }]);

        // Assert
        expect(created).toHaveLength(2);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(alice.friendUrls).toEqual(created.map((user) => user.url));
        expect(alice.friends).toHaveLength(2);
    });

    it('ignores unmatched URLs on delete and remove', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });

        await alice.relatedFriends.create([{ name: 'Bob' }, { name: 'Charlie' }]);

        const saveSpy = vi.spyOn(alice, 'save');
        let updatedCount = 0;

        User.on('updated', () => updatedCount++);

        // Act
        await alice.relatedFriends.delete('https://example.com/nonexistent');
        await alice.relatedFriends.remove('https://example.com/nonexistent');

        // Assert
        expect(saveSpy).not.toHaveBeenCalled();
        expect(updatedCount).toBe(0);
    });

    it('removes models without deleting them', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const [bob, charlie, dave] = await alice.relatedFriends.create([
            { name: 'Bob' },
            { name: 'Charlie' },
            { name: 'Dave' },
        ]);

        // Act - Remove by URL
        await alice.relatedFriends.remove(bob!.requireUrl());

        // Assert - Remove by URL
        const freshAlice = await User.findOrFail(alice.requireUrl());

        expect(alice.friends?.map((friend) => friend.url)).toEqual([charlie!.url, dave!.url]);
        expect(freshAlice.friendUrls).toEqual([charlie!.url, dave!.url]);
        expect(await User.find(bob!.requireUrl())).not.toBeNull();

        // Act - Remove all
        await alice.relatedFriends.removeAll();

        // Assert - Remove all
        expect(alice.friends).toHaveLength(0);
        expect(alice.friendUrls).toEqual([]);
        expect(await User.find(charlie!.requireUrl())).not.toBeNull();
    });

    it('deletes all models', async () => {
        // Arrange
        const alice = await User.create({ name: 'Alice' });
        const [bob, charlie] = await alice.relatedFriends.create([{ name: 'Bob' }, { name: 'Charlie' }]);

        // Act
        await alice.relatedFriends.deleteAll();

        // Assert
        expect(alice.friends).toHaveLength(0);
        expect(await User.find(bob!.requireUrl())).toBeNull();
        expect(await User.find(charlie!.requireUrl())).toBeNull();
    });

    it('validates batch foreign key constraints before mutating on detach, remove, and delete', async () => {
        // Arrange
        const TeamSchema = defineSchema({
            rdfContexts: { default: 'http://xmlns.com/foaf/0.1/' },
            rdfClasses: ['Group'],
            fields: {
                memberUrls: z.array(z.string()).min(1),
            },
            relations: {
                members: belongsToMany('User', 'memberUrls'),
            },
        });
        class Team extends TeamSchema {}

        bootModels({ Team });

        const alice = await User.create({ name: 'Alice' });
        const bob = await User.create({ name: 'Bob' });
        const team = await Team.create({ memberUrls: [alice.requireUrl(), bob.requireUrl()] });

        await team.loadRelation('members');

        // Act & Assert
        expect(() => team.relatedMembers.detach([...team.members!])).toThrow(InvalidAttributeError);
        expect(team.members).toHaveLength(2);
        expect(team.memberUrls).toHaveLength(2);

        await expect(team.relatedMembers.removeAll()).rejects.toThrow(InvalidAttributeError);
        expect(team.members).toHaveLength(2);

        await expect(team.relatedMembers.deleteAll()).rejects.toThrow(InvalidAttributeError);
        expect(team.members).toHaveLength(2);
        expect(await User.find(alice.requireUrl())).not.toBeNull();
        expect(await User.find(bob.requireUrl())).not.toBeNull();

        // Act & Assert - Detaching dangling required keys on parent marked for deletion does not throw
        const orphanTeam = await Team.create({ memberUrls: ['https://example.com/missing#it'] });

        await orphanTeam.loadRelation('members');
        orphanTeam.markForDeletion();

        expect(orphanTeam.relatedMembers.detachAll()).toEqual([]);
        expect(orphanTeam.memberUrls).toEqual(['https://example.com/missing#it']);
    });
});
