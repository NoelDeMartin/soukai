import { RDFLiteral, RDFQuad } from '@noeldemartin/solid-utils';
import { fakeDocumentUrl } from '@noeldemartin/testing';
import { invade } from '@noeldemartin/utils';
import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { CRDT_VALUE, RDF_TYPE, serializeTerm } from 'soukai-bis/lib/internals/rdf';
import { syncDocumentOperations } from 'soukai-bis/models/concerns/crdts';
import { getModelSnapshotKey, hydrateModel, serializeModel } from 'soukai-bis/models/concerns/serialization';
import type PropertyValueOperation from 'soukai-bis/models/crdts/PropertyValueOperation';
import { serializeQuadObjects } from 'soukai-bis/models/testing/helpers';
import TranslatableMovie from 'soukai-bis/models/testing/stubs/TranslatableMovie';
import { SCHEMA } from 'soukai-bis/testing/constants';
import { engine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it, vi } from 'vite-plus/test';
import z from 'zod';

import { bootModels } from './registry';
import { defineSchema } from './schema';

describe('Model translations', () => {
    it('defaults to untagged strings stored under the @none language key', async () => {
        // Act
        const movie = await TranslatableMovie.create({ name: 'Spirited Away' });

        // Assert
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(movie.name).toBe('Spirited Away');
        expect(movie.getAttributeTranslation('name', '@none')).toBe('Spirited Away');
        expect(movie.getAttributeTranslation('name', 'en')).toBeUndefined();
        expect(movie.getAttributeTranslations('name')).toEqual({ '@none': 'Spirited Away' });
        expect(serializeQuadObjects(document.statements(movie.url, `${SCHEMA}name`))).toEqual(['"Spirited Away"']);
    });

    it('supports schema-level default language via rdfLanguage()', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string().rdfLanguage('en-US'),
                description: z.string().rdfLanguage('en').optional(),
            },
        });

        bootModels({ Movie });

        // Act
        const movie = await Movie.create({ name: 'Spirited Away', description: 'A masterpiece' });

        // Assert
        const freshMovie = await Movie.findOrFail(movie.requireUrl());
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(movie.getAttributeTranslation('name', 'EN-US')).toBe('Spirited Away');
        expect(movie.getAttributeTranslation('name', '@none')).toBeUndefined();
        expect(movie.getAttributeTranslations('name')).toEqual({ 'en-us': 'Spirited Away' });
        expect(movie.getAttributeTranslations('description')).toEqual({ en: 'A masterpiece' });

        expect(serializeQuadObjects(document.statements(movie.url, `${SCHEMA}name`))).toEqual([
            '"Spirited Away"@en-us',
        ]);
        expect(serializeQuadObjects(document.statements(movie.url, `${SCHEMA}description`))).toEqual([
            '"A masterpiece"@en',
        ]);

        expect(freshMovie.name).toBe('Spirited Away');
        expect(freshMovie.getAttributeTranslations('name')).toEqual({ 'en-us': 'Spirited Away' });
        expect(freshMovie.description).toBe('A masterpiece');
        expect(freshMovie.getAttributeTranslations('description')).toEqual({ en: 'A masterpiece' });
        expect(freshMovie.isDirty()).toBe(false);
    });

    it('manages translations and preserves them on save and reload', async () => {
        // Arrange
        const movie = new TranslatableMovie({ name: 'Spirited Away' });
        const modifiedSpy = vi.fn();

        movie.on('modified', modifiedSpy);

        // Act - Set translations
        movie.setAttributeTranslation('name', 'es', 'El viaje de Chihiro');
        movie.setAttributeTranslation('name', 'JA', '千と千尋の神隠し');

        await movie.save();

        // Assert - Set translations
        const document = await engine.readDocument(movie.requireDocumentUrl());
        const freshMovie = await TranslatableMovie.findOrFail(movie.requireUrl());

        expect(modifiedSpy).toHaveBeenCalledWith({ model: movie, field: 'name' });
        expect(serializeQuadObjects(document.statements(movie.url, `${SCHEMA}name`)).sort()).toEqual(
            ['"Spirited Away"', '"El viaje de Chihiro"@es', '"千と千尋の神隠し"@ja'].sort(),
        );

        expect(freshMovie.name).toBe('Spirited Away');
        expect(freshMovie.getAttributeTranslation('name', '@none')).toBe('Spirited Away');
        expect(freshMovie.getAttributeTranslation('name', 'es')).toBe('El viaje de Chihiro');
        expect(freshMovie.getAttributeTranslation('name', 'ja')).toBe('千と千尋の神隠し');
        expect(freshMovie.getAttributeTranslations('name')).toEqual({
            '@none': 'Spirited Away',
            es: 'El viaje de Chihiro',
            ja: '千と千尋の神隠し',
        });
        expect(freshMovie.isDirty()).toBe(false);

        // Act - Update primary value
        await freshMovie.update({ name: 'Sen to Chihiro' });

        // Assert - Update primary value
        const updatedDocument = await engine.readDocument(movie.requireDocumentUrl());

        expect(serializeQuadObjects(updatedDocument.statements(movie.url, `${SCHEMA}name`)).sort()).toEqual(
            ['"Sen to Chihiro"', '"El viaje de Chihiro"@es', '"千と千尋の神隠し"@ja'].sort(),
        );

        // Act - Unset translation
        freshMovie.unsetAttributeTranslation('name', 'ja');

        const isDirtyBeforeSave = freshMovie.isDirty('name');
        const originalTranslationsBeforeSave = freshMovie.getOriginalAttributeTranslations('name');

        await freshMovie.save();

        // Assert - Unset translation
        const unsetDocument = await engine.readDocument(movie.requireDocumentUrl());

        expect(isDirtyBeforeSave).toBe(true);
        expect(originalTranslationsBeforeSave).toEqual({
            '@none': 'Sen to Chihiro',
            es: 'El viaje de Chihiro',
            ja: '千と千尋の神隠し',
        });
        expect(serializeQuadObjects(unsetDocument.statements(movie.url, `${SCHEMA}name`)).sort()).toEqual(
            ['"Sen to Chihiro"', '"El viaje de Chihiro"@es'].sort(),
        );
        expect(freshMovie.getAttributeTranslation('name', 'ja')).toBeUndefined();
        expect(freshMovie.getOriginalAttributeTranslations('name')).toEqual({
            '@none': 'Sen to Chihiro',
            es: 'El viaje de Chihiro',
        });
    });

    it('updates and promotes primary translations including @none', () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string().rdfLanguage('en').min(1),
            },
        });

        bootModels({ Movie });

        const movie = new Movie({ name: 'Spirited Away' });

        movie.setAttributeTranslation('name', 'es', 'El viaje de Chihiro');
        movie.setAttributeTranslation('name', '@none', 'Sen to Chihiro');

        // Act - Update primary language
        movie.setAttributeTranslation('name', 'en', 'Spirited Away (2001)');

        // Assert - Update primary language
        expect(movie.name).toBe('Spirited Away (2001)');
        expect(movie.getAttributeTranslations('name')).toEqual({
            en: 'Spirited Away (2001)',
            es: 'El viaje de Chihiro',
            '@none': 'Sen to Chihiro',
        });

        // Act - Unset primary language (promotes @none over es)
        movie.unsetAttributeTranslation('name', 'en');

        // Assert - Unset primary language
        expect(movie.name).toBe('Sen to Chihiro');
        expect(movie.getAttributeTranslations('name')).toEqual({
            '@none': 'Sen to Chihiro',
            es: 'El viaje de Chihiro',
        });

        // Act - Promote es
        movie.unsetAttributeTranslation('name', '@none');

        // Assert - Promote es
        expect(movie.name).toBe('El viaje de Chihiro');
        expect(movie.getAttributeTranslations('name')).toEqual({ es: 'El viaje de Chihiro' });

        // Act & Assert - Unset last translation
        expect(() => movie.unsetAttributeTranslation('name', 'es')).toThrow(InvalidAttributeError);
    });

    it('sets and unsets translations on optional fields', () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string(),
                tagline: z.string().rdfLanguage('en').optional(),
            },
        });

        bootModels({ Movie });

        const movie = new Movie({ name: 'Spirited Away' });

        // Act - Set non-default translation
        movie.setAttributeTranslation('tagline', 'es', 'Un viaje inolvidable');

        // Assert - Set non-default translation
        expect(movie.tagline).toBe('Un viaje inolvidable');
        expect(movie.getAttributeTranslations('tagline')).toEqual({ es: 'Un viaje inolvidable' });

        // Act - Set preferred language (becomes default)
        movie.setAttributeTranslation('tagline', 'en', 'An unforgettable journey');

        // Assert - Set preferred language
        expect(movie.tagline).toBe('An unforgettable journey');
        expect(movie.getAttributeTranslations('tagline')).toEqual({
            en: 'An unforgettable journey',
            es: 'Un viaje inolvidable',
        });

        // Act - Unset translations
        movie.unsetAttributeTranslation('tagline', 'en');
        movie.unsetAttributeTranslation('tagline', 'es');

        // Assert - Unset translations
        expect(movie.tagline).toBeUndefined();
        expect(movie.getAttributeTranslations('tagline')).toEqual({});
    });

    it('validates translation values', () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string().min(2),
            },
        });

        bootModels({ Movie });

        const movie = new Movie({ name: 'Spirited Away' });

        // Act & Assert
        expect(() => movie.setAttributeTranslation('name', 'es', 'a')).toThrow(InvalidAttributeError);
    });

    it('reads multilingual RDF documents written by external applications', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string(),
                localizedName: z.string().rdfProperty('name').rdfLanguage('es'),
            },
        });

        bootModels({ Movie });

        const url = await createMovieDocument([
            new RDFLiteral('El viaje de Chihiro', 'es'),
            new RDFLiteral('Spirited Away', 'en'),
            new RDFLiteral('千と千尋の神隠し', 'ja'),
        ]);

        // Act
        const movie = await Movie.findOrFail(url);

        // Assert
        expect(movie.name).toBe('Spirited Away');
        expect(movie.getAttributeTranslations('name')).toEqual({
            en: 'Spirited Away',
            es: 'El viaje de Chihiro',
            ja: '千と千尋の神隠し',
        });

        expect(movie.localizedName).toBe('El viaje de Chihiro');
        expect(movie.getAttributeTranslation('localizedName', 'en')).toBe('Spirited Away');
        expect(movie.getAttributeTranslations('localizedName')).toEqual({
            es: 'El viaje de Chihiro',
            en: 'Spirited Away',
            ja: '千と千尋の神隠し',
        });
    });

    it('preserves language tags when updating the primary value of external documents', async () => {
        // Arrange
        const url = await createMovieDocument([
            new RDFLiteral('El viaje de Chihiro', 'es'),
            new RDFLiteral('Spirited Away', 'en'),
            new RDFLiteral('千と千尋の神隠し', 'ja'),
        ]);
        const movie = await TranslatableMovie.findOrFail(url);

        // Act
        await movie.update({ name: 'Spirited Away (2001)' });

        // Assert
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(serializeQuadObjects(document.statements(url, `${SCHEMA}name`)).sort()).toEqual(
            ['"Spirited Away (2001)"@en', '"El viaje de Chihiro"@es', '"千と千尋の神隠し"@ja'].sort(),
        );
    });

    it('preserves untagged literals as @none when rdfLanguage() selects a tagged literal', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string().rdfLanguage('es'),
            },
        });

        bootModels({ Movie });

        const url = await createMovieDocument([
            new RDFLiteral('Spirited Away'),
            new RDFLiteral('El viaje de Chihiro', 'es'),
        ]);
        const movie = await Movie.findOrFail(url);
        const translations = movie.getAttributeTranslations('name');

        // Act
        await movie.update({ name: 'El viaje de Chihiro (2001)' });

        // Assert
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(translations).toEqual({
            es: 'El viaje de Chihiro',
            '@none': 'Spirited Away',
        });
        expect(serializeQuadObjects(document.statements(url, `${SCHEMA}name`)).sort()).toEqual(
            ['"Spirited Away"', '"El viaje de Chihiro (2001)"@es'].sort(),
        );
    });

    it('throws when multiple literals share the same language tag', async () => {
        // Arrange
        const url = await createMovieDocument([new RDFLiteral('Title A', 'en'), new RDFLiteral('Title B', 'en')]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Act & Assert
        await expect(TranslatableMovie.findOrFail(url)).rejects.toThrow(
            'Cannot cast multiple objects to a single value',
        );
        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith('Multiple objects found for single value', expect.anything());
    });

    it('records language tags and translations in CRDT history and snapshots', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            history: true,
            fields: {
                name: z.string().rdfLanguage('en'),
            },
        });

        bootModels({ Movie });

        const movie = await Movie.create({ name: 'Spirited Away' });

        vi.advanceTimersByTime(1);

        // Act - Save translation
        movie.setAttributeTranslation('name', 'es', 'El viaje de Chihiro');

        await movie.save();

        // Assert - Save translation
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(serializeQuadObjects(document.statements(undefined, CRDT_VALUE))).toEqual(
            expect.arrayContaining(['"Spirited Away"@en', '"El viaje de Chihiro"@es']),
        );
        expect(await syncDocumentOperations(movie.requireDocumentUrl())).toEqual({ updated: [] });

        // Act - Snapshot round-trip
        await movie.loadRelation('operations');

        const hydrated = (await hydrateModel(serializeModel(movie))) as InstanceType<typeof Movie>;

        // Assert - Snapshot round-trip
        const hydratedOperationValues = (hydrated.operations ?? [])
            .filter((operation) => 'values' in operation)
            .flatMap((operation) => (operation as PropertyValueOperation).values.map(serializeTerm));

        expect(hydrated.name).toBe('Spirited Away');
        expect(hydrated.getAttributeTranslation('name', 'en')).toBe('Spirited Away');
        expect(hydrated.getAttributeTranslation('name', 'es')).toBe('El viaje de Chihiro');
        expect(hydrated.getAttributeTranslations('name')).toEqual({
            en: 'Spirited Away',
            es: 'El viaje de Chihiro',
        });
        expect(hydrated.isDirty()).toBe(false);
        expect(hydratedOperationValues).toEqual(
            expect.arrayContaining(['"Spirited Away"@en', '"El viaje de Chihiro"@es']),
        );
    });

    it('clears all translations when unsetting an attribute', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string(),
                tagline: z.string().optional(),
            },
        });

        bootModels({ Movie });

        const movie = new Movie({ name: 'Spirited Away' });

        movie.setAttributeTranslation('tagline', 'en', 'An unforgettable journey');
        movie.setAttributeTranslation('tagline', 'es', 'Un viaje inolvidable');
        await movie.save();

        // Act
        movie.tagline = undefined;
        await movie.save();

        // Assert
        const document = await engine.readDocument(movie.requireDocumentUrl());

        expect(movie.tagline).toBeUndefined();
        expect(movie.getAttributeTranslations('tagline')).toEqual({});
        expect(document.statements(movie.url, `${SCHEMA}tagline`)).toEqual([]);
    });

    it('serializes translations with toTurtle() and toRDF()', async () => {
        // Arrange
        const movie = new TranslatableMovie({ name: 'Spirited Away' });

        movie.setAttributeTranslation('name', 'es', 'El viaje de Chihiro');
        movie.setAttributeTranslation('name', 'ja', '千と千尋の神隠し');

        // Act
        const quads = await movie.toRDF();
        const turtle = await movie.toTurtle();

        // Assert
        const nameQuads = quads.filter((quad) => quad.predicate.value === `${SCHEMA}name`);

        expect(serializeQuadObjects(nameQuads).sort()).toEqual(
            ['"Spirited Away"', '"El viaje de Chihiro"@es', '"千と千尋の神隠し"@ja'].sort(),
        );
        expect(turtle).toContain('"Spirited Away"');
        expect(turtle).toContain('"El viaje de Chihiro"@es');
        expect(turtle).toContain('"千と千尋の神隠し"@ja');
    });

    it('detects stale rdfProperties when languages or translations differ', async () => {
        // Arrange
        const Movie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string().rdfProperties(['name', 'alternateName']),
            },
        });

        bootModels({ Movie });

        const mismatchedDocumentUrl = fakeDocumentUrl();
        const mismatchedUrl = `${mismatchedDocumentUrl}#it`;
        const matchingDocumentUrl = fakeDocumentUrl();
        const matchingUrl = `${matchingDocumentUrl}#it`;

        await engine.createDocument(mismatchedDocumentUrl, [
            new RDFQuad(mismatchedUrl, RDF_TYPE, `${SCHEMA}Movie`),
            new RDFQuad(mismatchedUrl, `${SCHEMA}name`, new RDFLiteral('Spirited Away', 'en')),
            new RDFQuad(mismatchedUrl, `${SCHEMA}name`, new RDFLiteral('El viaje de Chihiro', 'es')),
            new RDFQuad(mismatchedUrl, `${SCHEMA}alternateName`, new RDFLiteral('Spirited Away', 'en')),
        ]);

        await engine.createDocument(matchingDocumentUrl, [
            new RDFQuad(matchingUrl, RDF_TYPE, `${SCHEMA}Movie`),
            new RDFQuad(matchingUrl, `${SCHEMA}name`, new RDFLiteral('Spirited Away', 'en')),
            new RDFQuad(matchingUrl, `${SCHEMA}name`, new RDFLiteral('El viaje de Chihiro', 'es')),
            new RDFQuad(matchingUrl, `${SCHEMA}alternateName`, new RDFLiteral('Spirited Away', 'en')),
            new RDFQuad(matchingUrl, `${SCHEMA}alternateName`, new RDFLiteral('El viaje de Chihiro', 'es')),
        ]);

        // Act
        const mismatchedMovie = await Movie.findOrFail(mismatchedUrl);
        const matchingMovie = await Movie.findOrFail(matchingUrl);

        // Assert
        expect(invade(mismatchedMovie, ['_staleRDFProperties'])._staleRDFProperties).toEqual(
            new Set([`${SCHEMA}alternateName`]),
        );
        expect(invade(matchingMovie, ['_staleRDFProperties'])._staleRDFProperties).toBeNull();
    });

    it('includes rdfLanguage in model snapshot keys', () => {
        // Arrange
        const EnglishMovie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: { name: z.string().rdfLanguage('en') },
        });

        bootModels({ EnglishMovie });

        // Act
        const plainKey = getModelSnapshotKey(TranslatableMovie);
        const englishKey = getModelSnapshotKey(EnglishMovie);

        // Assert
        expect(plainKey).not.toBe(englishKey);
    });

    async function createMovieDocument(names: RDFLiteral[]): Promise<string> {
        const documentUrl = fakeDocumentUrl();
        const url = `${documentUrl}#it`;

        await engine.createDocument(documentUrl, [
            new RDFQuad(url, RDF_TYPE, `${SCHEMA}Movie`),
            ...names.map((name) => new RDFQuad(url, `${SCHEMA}name`, name)),
        ]);

        return url;
    }
});
