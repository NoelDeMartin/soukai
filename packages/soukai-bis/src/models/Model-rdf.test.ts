import { isJsonLDGraph, turtleToQuads } from '@noeldemartin/solid-utils';
import type { JsonLD } from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer, fakeDocumentUrl } from '@noeldemartin/testing';
import { required } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import SolidEngine from 'soukai-bis/engines/SolidEngine';
import { setEngine } from 'soukai-bis/engines/state';
import { CRDT_CREATED_AT, CRDT_DATE, XSD_DATE_TIME } from 'soukai-bis/lib/internals/rdf';
import Episode from 'soukai-bis/testing/stubs/Episode';
import Movie from 'soukai-bis/testing/stubs/Movie';
import MovieWithHistory from 'soukai-bis/testing/stubs/MovieWithHistory';
import Season from 'soukai-bis/testing/stubs/Season';
import Show from 'soukai-bis/testing/stubs/Show';
import User from 'soukai-bis/testing/stubs/User';
import { loadFixture } from 'soukai-bis/testing/utils/fixtures';
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';
import z from 'zod';

import { bootModels } from './registry';
import { belongsToMany, documentContainsMany, hasMany, hasOne } from './relations/utils/fluent';
import { defineSchema } from './schema';
import type { ModelWithUrl } from './types';

describe('Model RDF', () => {
    it('converts models to rdf', async () => {
        // Arrange
        const user = await User.create({ name: 'Alice' });

        // Act
        const quads = await user.toRDF();
        const parsedUser = await User.fromRDF(quads).find(user.url);

        // Assert
        expectTypeOf(quads).toEqualTypeOf<Quad[]>();
        expect(quads.every((quad) => quad.graph.termType === 'DefaultGraph')).toBe(true);
        expect(quads.some((quad) => quad.subject.value === user.url)).toBe(true);
        expect(quads.some((quad) => quad.subject.value === `${user.url}-metadata`)).toBe(true);
        expect(parsedUser?.name).toEqual('Alice');
        expect(parsedUser?.createdAt).toEqual(user.createdAt);
    });

    it('follows main resources when finding models by document url', async () => {
        // Arrange
        const turtleUrl = fakeDocumentUrl();
        const jsonldUrl = fakeDocumentUrl();

        FakeServer.respond(
            turtleUrl,
            FakeResponse.success(`
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <> foaf:primaryTopic <#me> .
                <#me> a foaf:Person ; foaf:name "Alice" .
            `),
        );
        FakeServer.respond(
            jsonldUrl,
            FakeResponse.success(
                JSON.stringify({
                    '@context': { '@vocab': 'http://xmlns.com/foaf/0.1/' },
                    '@id': '#me',
                    '@type': 'Person',
                    name: 'Alice',
                }),
                { 'Content-Type': 'application/ld+json' },
            ),
        );

        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        // Act
        const turtleUser = await User.find(turtleUrl, { followMainResource: true });
        const jsonldUser = await User.find(jsonldUrl, { followMainResource: true });
        const requiredUser = await User.findOrFail(turtleUrl, { followMainResource: true });

        // Assert
        expect(turtleUser?.url).toEqual(`${turtleUrl}#me`);
        expect(jsonldUser?.url).toEqual(`${jsonldUrl}#me`);
        expect(requiredUser.url).toEqual(`${turtleUrl}#me`);
    });

    it('prefers exact urls over main resources', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();

        FakeServer.respond(
            documentUrl,
            FakeResponse.success(`
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .

                <> a foaf:Person ; foaf:name "Bob" ; foaf:primaryTopic <#me> .
                <#me> a foaf:Person ; foaf:name "Alice" .
            `),
        );

        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        // Act
        const user = await User.find(documentUrl, { followMainResource: true });

        // Assert
        expect(user?.url).toEqual(documentUrl);
    });

    it('ignores main resources that are not requested, declared, or matching', async () => {
        // Arrange
        const declaredUrl = fakeDocumentUrl();
        const undeclaredUrl = fakeDocumentUrl();
        const prefix = '@prefix foaf: <http://xmlns.com/foaf/0.1/> .';
        const person = '<#me> a foaf:Person ; foaf:name "Alice" .';

        FakeServer.respond(declaredUrl, FakeResponse.success(`${prefix} <> foaf:primaryTopic <#me> . ${person}`));
        FakeServer.respond(undeclaredUrl, FakeResponse.success(`${prefix} ${person}`));

        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        // Act
        const withoutOption = await User.find(declaredUrl);
        const undeclared = await User.find(undeclaredUrl, { followMainResource: true });
        const otherResource = await User.find(`${declaredUrl}#other`, { followMainResource: true });
        const otherModel = await Movie.find(declaredUrl, { followMainResource: true });

        // Assert
        expect(withoutOption).toBeNull();
        expect(undeclared).toBeNull();
        expect(otherResource).toBeNull();
        expect(otherModel).toBeNull();
    });

    it('creates models from turtle', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const turtle = `
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .

            <#it>
                a foaf:Person ;
                foaf:name "Alice" .
        `;

        // Act
        const user = await User.fromTurtle(turtle).find(`${documentUrl}#it`);
        const missing = await User.fromTurtle(turtle).find(`${documentUrl}#other`);

        // Assert
        expect(user).toBeInstanceOf(User);
        expect(user?.url).toEqual(`${documentUrl}#it`);
        expect(user?.name).toEqual('Alice');
        expect(missing).toBeNull();

        expectTypeOf(user).toEqualTypeOf<ModelWithUrl<User> | null>();
    });

    it('creates many models from turtle', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const turtle = `
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .

            <#alice> a foaf:Person ; foaf:name "Alice" .
            <#bob> a foaf:Person ; foaf:name "Bob" .
            <#movie> a <https://schema.org/Movie> .
        `;

        // Act
        const users = await User.fromTurtle(turtle, { baseIRI: documentUrl }).all();

        // Assert
        expect(users.map(({ url, name }) => [url, name])).toEqual([
            [`${documentUrl}#alice`, 'Alice'],
            [`${documentUrl}#bob`, 'Bob'],
        ]);

        expectTypeOf(users).toEqualTypeOf<ModelWithUrl<User>[]>();
    });

    it('creates many models from json-ld', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const json = {
            '@graph': [
                {
                    '@id': `${documentUrl}#alice`,
                    '@type': 'http://xmlns.com/foaf/0.1/Person',
                    'http://xmlns.com/foaf/0.1/name': 'Alice',
                },
                {
                    '@id': `${documentUrl}#bob`,
                    '@type': 'http://xmlns.com/foaf/0.1/Person',
                    'http://xmlns.com/foaf/0.1/name': 'Bob',
                },
                {
                    '@id': `${documentUrl}#movie`,
                    '@type': 'https://schema.org/Movie',
                },
            ],
        };

        // Act
        const users = await User.fromJsonLD(json).all();

        // Assert
        expect(users.map(({ url, name }) => [url, name])).toEqual([
            [`${documentUrl}#alice`, 'Alice'],
            [`${documentUrl}#bob`, 'Bob'],
        ]);

        expectTypeOf(users).toEqualTypeOf<ModelWithUrl<User>[]>();
    });

    it('creates models from RDF with all their rdf classes', async () => {
        // Arrange
        const Person = defineSchema({
            rdfContexts: { foaf: 'http://xmlns.com/foaf/0.1/', schema: 'https://schema.org/' },
            rdfClasses: ['foaf:Person', 'schema:Person'],
            timestamps: false,
        });
        const rdf = await turtleToQuads(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix schema: <https://schema.org/> .

            <https://alice.example/profile#me> a foaf:Person, schema:Person .
            <https://bob.example/profile#me> a foaf:Person .
        `);

        bootModels({ Person });

        // Act
        const people = await Person.fromRDF(rdf).all();
        const bob = await Person.fromRDF(rdf).find('https://bob.example/profile#me');

        // Assert
        expect(people.map(({ url }) => url)).toEqual(['https://alice.example/profile#me']);
        expect(bob).toBeNull();
    });

    it('serializes to JsonLD', async () => {
        // Arrange
        const user = await User.create({
            name: 'John Doe',
            friendUrls: ['https://example.pod/alice#me'],
        });

        // Act & Assert
        await expect(await user.toJsonLD()).toEqualJsonLD({
            '@context': {
                '@vocab': 'http://xmlns.com/foaf/0.1/',
                crdt: 'https://vocab.noeldemartin.com/crdt/',
                metadata: { '@reverse': 'crdt:resource' },
            },
            '@id': user.url,
            '@type': 'Person',
            name: 'John Doe',
            knows: [{ '@id': 'https://example.pod/alice#me' }],
            metadata: {
                '@id': user.url + '-metadata',
                '@type': 'crdt:Metadata',
                'crdt:createdAt': {
                    '@type': XSD_DATE_TIME,
                    '@value': user.createdAt?.toISOString(),
                },
                'crdt:updatedAt': {
                    '@type': XSD_DATE_TIME,
                    '@value': user.updatedAt?.toISOString(),
                },
            },
        });
    });

    it('can omit timestamp metadata and history independently from RDF exports', async () => {
        // Arrange
        class ExportedMovie extends defineSchema(Movie, { history: true }) {}
        bootModels({ ExportedMovie });

        const movie = await ExportedMovie.create({ title: 'Spirited Away' });
        await movie.update({ title: 'Sen to Chihiro' });

        // Act
        const withoutTimestamps = await movie.toRDF({ timestamps: false });
        const withoutHistory = await turtleToQuads(await movie.toTurtle({ history: false }));

        // Assert
        expect(withoutTimestamps.some(({ predicate }) => predicate.value === CRDT_CREATED_AT)).toBe(false);
        expect(withoutTimestamps.some(({ predicate }) => predicate.value === CRDT_DATE)).toBe(true);
        expect(withoutHistory.some(({ predicate }) => predicate.value === CRDT_CREATED_AT)).toBe(true);
        expect(withoutHistory.some(({ predicate }) => predicate.value === CRDT_DATE)).toBe(false);
    });

    it('omits model IDs while preserving links in JSON-LD exports', async () => {
        const ExportedMovie = defineSchema(Movie, { fields: { sameAs: z.url() } });
        bootModels({ ExportedMovie });

        const movie = required(
            await ExportedMovie.fromTurtle(`
                @prefix schema: <https://schema.org/> .
                <#it> a schema:Movie ; schema:name "Spirited Away" ; schema:sameAs <https://example.com/movie> .
                <#watch> a schema:WatchAction ; schema:object <#it> ;
                    schema:startTime "2020-01-01T00:00:00.000Z" .
            `).create(),
        );
        const jsonld = await movie.toJsonLD({ ids: false, timestamps: false, history: false });
        const graph = isJsonLDGraph(jsonld) ? jsonld['@graph'] : [];
        const movieNode = required(graph.find((node) => Array.isArray(node['https://schema.org/name'])));

        expect(graph).toHaveLength(2);
        expect(movieNode['@id']).toMatch(/^_:/);
        expect(movieNode['https://schema.org/sameAs']).toEqual([{ '@id': 'https://example.com/movie' }]);
        expect(graph).toContainEqual(
            expect.objectContaining({ 'https://schema.org/object': [{ '@id': movieNode['@id'] }] }),
        );
        expect(JSON.stringify(graph)).not.toContain(movie.url);
    });

    it('embeds relations in framed JSON-LD exports', async () => {
        // Arrange
        const movie = await MovieWithHistory.create({ title: 'Spirited Away' });
        const action = await movie.relatedAction.create({ startTime: new Date('2020-01-01T00:00:00.000Z') });

        await movie.update({ title: 'Sen to Chihiro' });

        // Act
        const jsonld = await movie.toJsonLD({ framed: true });
        const restored = await MovieWithHistory.fromJsonLD(jsonld).find();

        // Assert
        const metadata = { '@type': 'crdt:Metadata', 'crdt:createdAt': { '@type': XSD_DATE_TIME } };

        expect(jsonld).toMatchObject({
            '@context': {
                '@vocab': 'https://schema.org/',
                crdt: 'https://vocab.noeldemartin.com/crdt/',
                action: { '@reverse': 'object' },
                metadata: { '@reverse': 'crdt:resource' },
                operations: { '@reverse': 'crdt:resource' },
            },
            '@id': movie.url,
            '@type': 'Movie',
            name: 'Sen to Chihiro',
            metadata: { '@id': `${movie.url}-metadata`, ...metadata },
            action: {
                '@id': action.url,
                '@type': 'WatchAction',
                startTime: { '@type': XSD_DATE_TIME, '@value': '2020-01-01T00:00:00.000Z' },
                metadata: { '@id': `${action.url}-metadata`, ...metadata },
            },
        });
        expect(jsonld.operations).toHaveLength(2);
        expect(jsonld.action).not.toHaveProperty('object');
        await expect(jsonld).toEqualJsonLD(await movie.toJsonLD());
        expect(restored?.title).toEqual('Sen to Chihiro');
        expect(restored?.action?.url).toEqual(action.url);
    });

    it('embeds nested relations with their own metadata and operations in framed JSON-LD exports', async () => {
        // Arrange
        const documentUrl = 'https://alice.example/shows/breaking-bad';

        class ShowWithHistory extends defineSchema(Show, { history: true }) {}

        class SeasonWithHistory extends defineSchema(Season, {
            history: true,
            fields: { name: z.string() },
            relations: { episodes: hasMany('Episode', 'seasonUrl').usingSameDocument() },
        }) {}

        class EpisodeWithHistory extends defineSchema(Episode, {
            history: true,
            fields: { seasonUrl: z.url().rdfProperty('partOfSeason').optional() },
            relations: { watchAction: hasOne('WatchAction', 'objectUrl').usingSameDocument() },
        }) {}

        bootModels({ ShowWithHistory, Season: SeasonWithHistory, Episode: EpisodeWithHistory });

        FakeServer.respondWith(documentUrl, () => FakeResponse.success(fixture('show.ttl')));
        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        const show = await ShowWithHistory.findOrFail(`${documentUrl}#it`);

        // Act
        const jsonld = await show.toJsonLD({ framed: true });
        const minimalJsonld = await show.toJsonLD({ framed: true, ids: false, timestamps: false, history: false });

        // Assert
        expect(jsonld).toEqual(fixture<JsonLD>('show.jsonld'));
        await expect(jsonld).toEqualJsonLD(await show.toJsonLD());
        expect(minimalJsonld).toEqual({
            '@context': {
                '@vocab': 'https://schema.org/',
                episodes: { '@reverse': 'partOfSeason' },
                watchAction: { '@reverse': 'object' },
            },
            '@type': 'TVSeries',
            name: 'Breaking Bad',
            containsSeason: [
                {
                    '@type': 'TVSeason',
                    name: 'Season One',
                    episodes: [
                        {
                            '@type': 'TVEpisode',
                            name: 'Pilot',
                            watchAction: {
                                '@type': 'WatchAction',
                                startTime: {
                                    '@type': XSD_DATE_TIME,
                                    '@value': '2020-01-02T00:00:00.000Z',
                                },
                            },
                        },
                        { '@type': 'TVEpisode', name: "Cat's in the Bag..." },
                    ],
                },
                {
                    '@type': 'TVSeason',
                    name: 'Season 2',
                    episodes: [{ '@type': 'TVEpisode', name: 'Seven Thirty-Seven' }],
                },
            ],
        });
    });

    it('omits model IDs in framed JSON-LD exports', async () => {
        // Arrange
        const movie = new Movie({ title: 'Spirited Away' });

        movie.relatedAction.attach({ startTime: new Date('2020-01-01T00:00:00.000Z') });

        const expected = {
            '@context': { '@vocab': 'https://schema.org/', action: { '@reverse': 'object' } },
            '@type': 'Movie',
            name: 'Spirited Away',
            action: {
                '@type': 'WatchAction',
                startTime: { '@type': XSD_DATE_TIME, '@value': '2020-01-01T00:00:00.000Z' },
            },
        };

        // Act
        const options = { framed: true, ids: false, timestamps: false, history: false };
        const draft = await movie.toJsonLD(options);

        await movie.save();

        const saved = await movie.toJsonLD(options);

        // Assert
        expect(draft).toEqual(expected);
        expect(saved).toEqual(expected);
    });

    it('preserves cycles, name clashes, and unlinked models in framed JSON-LD exports', async () => {
        // Arrange
        class Page extends defineSchema({
            rdfContext: 'https://example.org/',
            timestamps: false,
            fields: {
                description: z.string().rdfProperty('children').optional(),
                parentUrl: z.url().rdfProperty('parent').optional(),
                linkUrls: z.array(z.url()).rdfProperty('link').default([]),
            },
            relations: {
                children: hasMany('Page' as 'User', 'parentUrl').usingSameDocument(),
                links: belongsToMany('Page' as 'User', 'linkUrls').usingSameDocument(),
                notes: documentContainsMany('Note' as 'Post').usingSameDocument(),
            },
        }) {}

        class Note extends defineSchema({
            rdfContext: 'https://example.org/',
            timestamps: false,
            fields: { text: z.string() },
        }) {}

        bootModels({ Page, Note });

        const page = required(
            await Page.fromTurtle(`
                @prefix ex: <https://example.org/> .

                <#root> a ex:Page ; ex:children "clash" ; ex:link <#child>, <https://example.com/external> .
                <#child> a ex:Page ; ex:parent <#root> ; ex:link <#root> .
                <#note> a ex:Note ; ex:text "Unlinked" .
            `).find('https://alice.example/page#root'),
        );

        // Act
        const jsonld = await page.toJsonLD({ framed: true });
        const jsonldWithoutIds = await page.toJsonLD({ framed: true, ids: false });

        // Assert
        await expect(jsonld).toEqualJsonLD(await page.toJsonLD());
        expect(jsonld).toMatchObject({
            '@id': 'https://alice.example/page#root',
            'https://example.org/children': 'clash',
            children: [{ '@id': 'https://alice.example/page#child' }],
            '@included': { '@id': 'https://alice.example/page#note', text: 'Unlinked' },
        });
        expect(jsonldWithoutIds).toMatchObject({
            '@id': expect.stringMatching(/^_:/),
            link: expect.arrayContaining([
                expect.objectContaining({ '@type': 'Page', link: { '@id': jsonldWithoutIds['@id'] } }),
                { '@id': 'https://example.com/external' },
            ]),
        });
        expect(jsonldWithoutIds['@included']).toEqual({ '@type': 'Note', text: 'Unlinked' });
    });

    it('serializes to Turtle', async () => {
        // Arrange
        const user = await User.create({
            name: 'John Doe',
            friendUrls: ['https://example.pod/alice#me'],
        });
        const documentUrl = user.requireDocumentUrl();

        // Act & Assert
        expect(await user.toTurtle()).toEqualTurtle(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <${documentUrl}#it>
                a foaf:Person ;
                foaf:name "John Doe" ;
                foaf:knows <https://example.pod/alice#me> .

            <${documentUrl}#it-metadata>
                a crdt:Metadata ;
                crdt:resource <${documentUrl}#it> ;
                crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                crdt:updatedAt "[[.*]]"^^xsd:dateTime .
        `);
    });

    it('serializes multiple rdf classes', async () => {
        // Arrange
        const Person = defineSchema({
            rdfContexts: { foaf: 'http://xmlns.com/foaf/0.1/', schema: 'https://schema.org/' },
            rdfClasses: ['foaf:Person', 'schema:Person'],
            timestamps: false,
        });

        bootModels({ Person });

        // Act
        const turtle = await new Person({ url: 'https://alice.example/profile#me' }).toTurtle();

        // Assert
        expect(turtle).toContain('<http://xmlns.com/foaf/0.1/Person>');
        expect(turtle).toContain('<https://schema.org/Person>');
    });

    it('omits document links when serializing models', async () => {
        // Arrange
        setEngine(new SolidEngine({ fetch: FakeServer.fetch }));

        const documentUrl = fakeDocumentUrl();
        const createdDocumentTurtle = `
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix schema: <https://schema.org/> .

            <> foaf:primaryTopic <#alice> .

            <#alice>
                a foaf:Person ;
                foaf:name "Alice" ;
                schema:mainEntityOfPage <> .
        `;

        FakeServer.respondOnce(documentUrl, FakeResponse.notFound()); // Check before creating alice
        FakeServer.respondOnce(documentUrl, FakeResponse.created()); // Create document with alice
        FakeServer.respondOnce(documentUrl, createdDocumentTurtle); // Check before creating bob (exists)
        FakeServer.respondOnce(documentUrl, createdDocumentTurtle); // Read before updating with bob
        FakeServer.respondOnce(documentUrl, FakeResponse.success()); // Update document with bob

        const alice = await User.create({ url: `${documentUrl}#alice`, name: 'Alice' });
        const bob = await User.create({ url: `${documentUrl}#bob`, name: 'Bob' });

        // Act & Assert
        expect(await alice.toTurtle()).toEqualTurtle(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <${alice.url}>
                a foaf:Person ;
                foaf:name "Alice" .

            <${alice.url}-metadata>
                a crdt:Metadata ;
                crdt:resource <${alice.url}> ;
                crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                crdt:updatedAt "[[.*]]"^^xsd:dateTime .
        `);

        expect(await bob.toTurtle()).toEqualTurtle(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <${bob.url}>
                a foaf:Person ;
                foaf:name "Bob" .

            <${bob.url}-metadata>
                a crdt:Metadata ;
                crdt:resource <${bob.url}> ;
                crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                crdt:updatedAt "[[.*]]"^^xsd:dateTime .
        `);
    });

    it('serializes unsaved models with empty rdfDefaultResourceHash', async () => {
        class Hashless extends defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'Thing',
            rdfDefaultResourceHash: '',
            timestamps: false,
            fields: { name: z.string() },
        }) {}

        bootModels({ Hashless });

        const model = new Hashless({ name: 'Root' });

        expect(await model.toTurtle()).toEqualTurtle(`
            @prefix schema: <https://schema.org/> .

            <>
                a schema:Thing ;
                schema:name "Root" .
        `);
    });

    function fixture<T = string>(name: string): T {
        return loadFixture<T>(new URL(`./testing/fixtures/${name}`, import.meta.url));
    }
});
