import { SolidDocument, turtleToQuadsSync } from '@noeldemartin/solid-utils';
import { syncFixture } from 'soukai-bis/jobs/sync/testing/helpers';
import { bootModels } from 'soukai-bis/models/registry';
import { belongsToOne, documentContainsMany, hasMany } from 'soukai-bis/models/relations/utils/fluent';
import { defineSchema } from 'soukai-bis/models/schema';
import Movie from 'soukai-bis/testing/stubs/Movie';
import MoviesList from 'soukai-bis/testing/stubs/MoviesList';
import { describe, expect, it } from 'vite-plus/test';
import { string, url } from 'zod';

import { getDocumentPrimaryResources } from './primary-resources';

describe('Sync document primary resources', () => {
    it('excludes transitively owned belongsTo same-document resources', () => {
        // Arrange
        const documentUrl = 'https://alice.example/lists/favorites';
        const document = new SolidDocument(
            documentUrl,
            turtleToQuadsSync(syncFixture('movies-list.ttl', { documentUrl })),
        );

        // Act
        const primaryResources = getDocumentPrimaryResources(document, [MoviesList, Movie]);

        // Assert
        expect(Array.from(primaryResources.keys())).toEqual([`${documentUrl}#it`]);
    });

    it('excludes owned hasMany same-document resources', () => {
        // Arrange
        const OwnedNote = defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'NoteDigitalDocument',
            fields: {
                aboutUrl: url().rdfProperty('about'),
            },
        });
        const AnnotatedMovie = defineSchema(Movie, {
            relations: {
                notes: hasMany('OwnedNote' as never, 'aboutUrl').usingSameDocument(),
            },
        });

        bootModels({ AnnotatedMovie, OwnedNote });

        const documentUrl = 'https://alice.example/movies/alien';
        const document = new SolidDocument(
            documentUrl,
            turtleToQuadsSync(
                `
                    @prefix schema: <https://schema.org/> .

                    <#it>
                        a schema:Movie ;
                        schema:name "Alien" .

                    <#note-1>
                        a schema:NoteDigitalDocument ;
                        schema:about <#it> .
                `,
                { baseIRI: documentUrl },
            ),
        );

        // Act
        const primaryResources = getDocumentPrimaryResources(document, [AnnotatedMovie, OwnedNote]);

        // Assert
        expect(Array.from(primaryResources.keys())).toEqual([`${documentUrl}#it`]);
    });

    it('excludes documentContainsMany resources', () => {
        // Arrange
        const ContainedEntry = defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'Thing',
            fields: {
                name: string(),
            },
        });
        const RegistryDoc = defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'ItemList',
            relations: {
                entries: documentContainsMany('ContainedEntry' as never),
            },
        });

        bootModels({ RegistryDoc, ContainedEntry });

        const documentUrl = 'https://alice.example/registry';
        const document = new SolidDocument(
            documentUrl,
            turtleToQuadsSync(
                `
                    @prefix schema: <https://schema.org/> .

                    <#it> a schema:ItemList .
                    <#entry-1> a schema:Thing ; schema:name "One" .
                `,
                { baseIRI: documentUrl },
            ),
        );

        // Act
        const primaryResources = getDocumentPrimaryResources(document, [RegistryDoc, ContainedEntry]);

        // Assert
        expect(Array.from(primaryResources.keys())).toEqual([`${documentUrl}#it`]);
    });

    it('preserves multiple independent root resources and mutual cycles while excluding cycle children', () => {
        // Arrange
        const CycleA = defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'Person',
            fields: {
                partnerUrl: url().rdfProperty('knows').optional(),
            },
            relations: {
                partner: belongsToOne('CycleB' as never, 'partnerUrl').usingSameDocument(),
            },
        });
        const CycleB = defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'Organization',
            fields: {
                memberUrl: url().rdfProperty('member').optional(),
                featuredMovieUrl: url().rdfProperty('subjectOf').optional(),
            },
            relations: {
                member: belongsToOne('CycleA' as never, 'memberUrl').usingSameDocument(),
                featuredMovie: belongsToOne('Movie', 'featuredMovieUrl').usingSameDocument(),
            },
        });

        bootModels({ CycleA, CycleB });

        const documentUrl = 'https://alice.example/mixed';
        const document = new SolidDocument(
            documentUrl,
            turtleToQuadsSync(
                `
                    @prefix schema: <https://schema.org/> .

                    <#a> a schema:Person ; schema:knows <#b> .
                    <#b> a schema:Organization ; schema:member <#a> ; schema:subjectOf <#cycle-child> .
                    <#cycle-child> a schema:Movie ; schema:name "Owned by Cycle" .
                    <#movie> a schema:Movie ; schema:name "Alien" .
                `,
                { baseIRI: documentUrl },
            ),
        );

        // Act
        const primaryResources = getDocumentPrimaryResources(document, [CycleA, CycleB, Movie]);

        // Assert
        expect(Array.from(primaryResources.keys())).toEqual([
            `${documentUrl}#a`,
            `${documentUrl}#b`,
            `${documentUrl}#movie`,
        ]);
    });
});
