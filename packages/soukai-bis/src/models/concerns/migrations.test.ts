import { expandIRI, quadsToTurtle, turtleToQuads } from '@noeldemartin/solid-utils';
import { FakeResponse, FakeServer } from '@noeldemartin/testing';
import { required } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import { setEngine } from 'soukai-bis/engines/state';
import InvalidAttributesError from 'soukai-bis/errors/InvalidAttributesError';
import { serializeTerm } from 'soukai-bis/lib/internals/rdf';
import MigratingTask from 'soukai-bis/models/concerns/testing/stubs/MigratingTask';
import MigratingTaskICalSchema from 'soukai-bis/models/concerns/testing/stubs/MigratingTask.ical.schema';
import type PropertyOperation from 'soukai-bis/models/crdts/PropertyOperation';
import SetPropertyOperation from 'soukai-bis/models/crdts/SetPropertyOperation';
import { bootModels } from 'soukai-bis/models/registry';
import { remote } from 'soukai-bis/models/remote';
import { defineSchema } from 'soukai-bis/models/schema';
import { ICAL, SCHEMA } from 'soukai-bis/testing/constants';
import Task from 'soukai-bis/testing/stubs/Task';
import TaskICalSchema from 'soukai-bis/testing/stubs/Task.ical.schema';
import TaskWithCasts from 'soukai-bis/testing/stubs/TaskWithCasts';
import { STATUS_COMPLETED } from 'soukai-bis/testing/stubs/TaskWithCasts.schema';
import { engine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';

describe('Schema migrations', () => {
    it('migrates models with history', async () => {
        // Arrange

        const createdAt = new Date();
        const task = await MigratingTask.create({ name: 'Learn Solid', priority: 1 });

        vi.advanceTimersByTime(1000);

        const updatedAt = new Date();

        await task.update({ description: 'Read the spec' });

        vi.advanceTimersByTime(1000);

        const documentUrl = task.requireDocumentUrl();
        const freshTask = await MigratingTask.findOrFail(task.url);

        // Act
        const migrated = await freshTask.migrateSchema(MigratingTaskICalSchema);

        // Assert
        const quads = await documentQuads(documentUrl);
        const operations = required(migrated.operations) as PropertyOperation[];
        const operationsSummary = operations
            .map((operation) => ({
                resourceUrl: operation.resourceUrl,
                property: operation.property,
                date: operation.date,
                value: operation instanceof SetPropertyOperation ? operation.value : null,
            }))
            .sort((a, b) => a.property.localeCompare(b.property));

        expect(migrated).toBeInstanceOf(MigratingTask);
        expect(migrated.url).toEqual(`${documentUrl}#task`);
        expect(migrated.name).toEqual('Learn Solid');
        expect(migrated.description).toEqual('Read the spec');
        expect(migrated.status).toEqual('NEEDS-ACTION');
        expect(migrated.getAttributes()).not.toHaveProperty('priority');
        expect(migrated.isDirty()).toBe(false);
        expect(migrated.createdAt).toEqual(createdAt);
        expect(migrated.updatedAt).toEqual(updatedAt);
        expect(migrated.metadata?.resourceUrl).toEqual(`${documentUrl}#task`);
        expect(migrated.getSourceDocumentUrl()).toEqual(documentUrl);

        expect(subjectStatements(quads, documentUrl)).toEqual({});
        expect(subjectStatements(quads, `${documentUrl}#task`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${ICAL}Vtodo`],
            [`${ICAL}summary`]: ['Learn Solid'],
            [`${ICAL}description`]: ['Read the spec'],
            [`${ICAL}status`]: ['NEEDS-ACTION'],
            [expandIRI('schema:description')]: ['Read the spec'],
        });

        expect(operationsSummary).toEqual([
            {
                resourceUrl: `${documentUrl}#task`,
                property: `${ICAL}description`,
                date: updatedAt,
                value: ['Read the spec'],
            },
            { resourceUrl: `${documentUrl}#task`, property: `${ICAL}status`, date: updatedAt, value: ['NEEDS-ACTION'] },
            { resourceUrl: `${documentUrl}#task`, property: `${ICAL}summary`, date: createdAt, value: ['Learn Solid'] },
            {
                resourceUrl: `${documentUrl}#task`,
                property: expandIRI('schema:description'),
                date: updatedAt,
                value: ['Read the spec'],
            },
        ]);

        // Existing operations keep their urls, which were derived from the old resource url.
        expect(operations.filter((operation) => operation.url?.startsWith(`${documentUrl}#operation-`))).toHaveLength(
            2,
        );
        expect(
            operations.filter((operation) => operation.url?.startsWith(`${documentUrl}#task-operation-`)),
        ).toHaveLength(2);
    });

    it('keeps separate histories for fields with multiple properties', async () => {
        // Arrange

        class AliasedTask extends defineSchema(MigratingTask, {
            fields: { name: z.string().rdfProperties(['name', 'alternateName']) },
        }) {}

        const AliasedTaskICalSchema = defineSchema(MigratingTaskICalSchema, {
            fields: { name: z.string().rdfProperties(['summary', 'comment']) },
        });

        bootModels({ AliasedTask });

        const task = await AliasedTask.create({ name: 'Learn Solid' });

        vi.advanceTimersByTime(1000);
        await task.update({ name: 'Learn Solid Pods' });

        const freshTask = await AliasedTask.findOrFail(task.url);
        const existingOperations = (await freshTask.loadRelation('operations')) as PropertyOperation[];

        // Act
        const migrated = await freshTask.migrateSchema(AliasedTaskICalSchema);

        // Assert
        const operations = required(migrated.operations) as SetPropertyOperation[];
        const propertyOperations = (property: string) =>
            operations
                .filter((operation) => operation.property === property)
                .sort((a, b) => a.date.getTime() - b.date.getTime())
                .map((operation) => ({ url: operation.url, value: operation.value }));
        const existingUrl = (property: string, value: string) =>
            existingOperations.find(
                (operation) =>
                    operation.property === property && (operation as SetPropertyOperation).value[0] === value,
            )?.url;

        expect(propertyOperations(`${ICAL}summary`)).toEqual([
            { url: existingUrl(expandIRI('schema:name'), 'Learn Solid'), value: ['Learn Solid'] },
            { url: existingUrl(expandIRI('schema:name'), 'Learn Solid Pods'), value: ['Learn Solid Pods'] },
        ]);
        expect(propertyOperations(`${ICAL}comment`)).toEqual([
            { url: existingUrl(expandIRI('schema:alternateName'), 'Learn Solid'), value: ['Learn Solid'] },
            { url: existingUrl(expandIRI('schema:alternateName'), 'Learn Solid Pods'), value: ['Learn Solid Pods'] },
        ]);
    });

    it('replaces operations that would tie with new ones', async () => {
        // Arrange

        const CapitalizedSchema = defineSchema(MigratingTaskICalSchema, {
            hooks: {
                beforeInitialize(attributes) {
                    attributes.status ??= 'NEEDS-ACTION';
                    attributes.name = String(attributes.name).replace(/\b\w/g, (letter) => letter.toUpperCase());
                },
            },
        });
        const task = await MigratingTask.create({ name: 'Learn solid' });

        vi.advanceTimersByTime(1000);

        const updatedAt = new Date();

        await task.update({ name: 'learn solid' });

        const freshTask = await MigratingTask.findOrFail(task.url);
        const existingOperations = (await freshTask.loadRelation('operations')) as PropertyOperation[];

        // Act
        const migrated = await freshTask.migrateSchema(CapitalizedSchema);

        // Assert
        const nameOperations = (required(migrated.operations) as SetPropertyOperation[])
            .filter((operation) => operation.property === `${ICAL}summary`)
            .sort((a, b) => a.date.getTime() - b.date.getTime());

        expect(migrated.name).toEqual('Learn Solid');
        expect(nameOperations).toHaveLength(2);
        expect(nameOperations.map((operation) => operation.value)).toEqual([['Learn solid'], ['Learn Solid']]);
        expect(nameOperations[1]?.date).toEqual(updatedAt);
        expect(existingOperations.map((operation) => operation.url)).toContain(nameOperations[1]?.url);
    });

    it('folds array operations to check history values', async () => {
        // Arrange

        class KeywordsTask extends defineSchema(Task, {
            history: true,
            rdfDefaultResourceHash: '',
            fields: { keywords: z.array(z.string()).optional() },
        }) {}

        bootModels({ KeywordsTask });

        const task = await KeywordsTask.create({ name: 'Learn Solid', keywords: ['solid'] });

        vi.advanceTimersByTime(1000);

        await task.update({ keywords: ['solid', 'rdf'] });

        vi.advanceTimersByTime(1000);

        const freshTask = await KeywordsTask.findOrFail(task.url);

        // Act
        const migrated = await freshTask.migrateSchema(
            defineSchema(KeywordsTask, { fields: { description: z.string().optional() } }),
        );

        // Assert
        const keywordsOperations = (required(migrated.operations) as PropertyOperation[]).filter(
            (operation) => operation.property === expandIRI('schema:keywords'),
        );

        expect(migrated.keywords).toEqual(['solid', 'rdf']);
        expect(keywordsOperations.map((operation) => operation.static().modelName).sort()).toEqual([
            'AddPropertyOperation',
            'SetPropertyOperation',
        ]);
    });

    it('produces the same document when migrating copies separately', async () => {
        // Arrange

        const task = await MigratingTask.create({ name: 'Learn Solid', priority: 1 });

        vi.advanceTimersByTime(1000);
        await task.update({ description: 'Read the spec' });

        const documentUrl = task.requireDocumentUrl();
        const otherEngine = new InMemoryEngine();

        await otherEngine.createDocument(documentUrl, await documentQuads(documentUrl));

        // Act
        await (await MigratingTask.findOrFail(task.url)).migrateSchema(MigratingTaskICalSchema);

        vi.advanceTimersByTime(1000);
        setEngine(otherEngine);

        await (await MigratingTask.findOrFail(task.url)).migrateSchema(MigratingTaskICalSchema);

        // Assert
        const otherQuads = (await otherEngine.readDocument(documentUrl)).getQuads();

        expect(quadsToTurtle(otherQuads)).toEqualTurtle(quadsToTurtle(await documentQuads(documentUrl)));
    });

    it('migrates models without history', async () => {
        // Arrange
        const task = await Task.create({ name: 'Learn Solid', projectUrl: 'solid://projects/solid#it' });
        const documentUrl = task.requireDocumentUrl();

        // Act
        const migrated = await task.migrateSchema(TaskICalSchema);

        // Assert
        const quads = await documentQuads(documentUrl);

        expect(migrated).toBeInstanceOf(Task);
        expect(migrated.url).toEqual(`${documentUrl}#task`);
        expect(migrated.name).toEqual('Learn Solid');
        expect(migrated.projectUrl).toEqual('solid://projects/solid#it');
        expect(migrated.createdAt).toEqual(task.createdAt);
        expect(migrated.updatedAt).toEqual(task.updatedAt);

        expect(subjectStatements(quads, `${documentUrl}#it`)).toEqual({});
        expect(subjectStatements(quads, `${documentUrl}#task`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${ICAL}Vtodo`],
            [`${ICAL}summary`]: ['Learn Solid'],
            [`${ICAL}relatedTo`]: ['solid://projects/solid#it'],
        });
        expect(subjectStatements(quads, required(task.metadata?.url))).toMatchObject({
            'https://vocab.noeldemartin.com/crdt/resource': [`${documentUrl}#task`],
        });
    });

    it('moves legacy timestamps to metadata', async () => {
        // Arrange
        const documentUrl = 'solid://tasks/learn-solid';
        const quads = await turtleToQuads(`
            @prefix schema: <https://schema.org/> .
            @prefix purl: <http://purl.org/dc/terms/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <${documentUrl}#it>
                a schema:Action ;
                schema:name "Learn Solid" ;
                purl:created "2020-01-01T00:00:00.000Z"^^xsd:dateTime ;
                purl:modified "2020-01-02T00:00:00.000Z"^^xsd:dateTime .
        `);
        const TaskICalSameUrlSchema = defineSchema(TaskICalSchema, { rdfDefaultResourceHash: 'it' });

        await engine.createDocument(documentUrl, quads);

        const task = await Task.findOrFail(`${documentUrl}#it`);

        // Act
        const migrated = await task.migrateSchema(TaskICalSameUrlSchema);

        // Assert
        const migratedQuads = await documentQuads(documentUrl);

        expect(migrated.url).toEqual(`${documentUrl}#it`);
        expect(migrated.createdAt).toEqual(new Date('2020-01-01T00:00:00.000Z'));
        expect(migrated.updatedAt).toEqual(new Date('2020-01-02T00:00:00.000Z'));
        expect(migrated.metadata?.exists()).toBe(true);
        expect(subjectStatements(migratedQuads, `${documentUrl}#it`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${ICAL}Vtodo`],
            [`${ICAL}summary`]: ['Learn Solid'],
        });
        expect(subjectStatements(migratedQuads, `${documentUrl}#it-metadata`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': ['https://vocab.noeldemartin.com/crdt/Metadata'],
            'https://vocab.noeldemartin.com/crdt/resource': [`${documentUrl}#it`],
            'https://vocab.noeldemartin.com/crdt/createdAt': ['2020-01-01T00:00:00.000Z'],
            'https://vocab.noeldemartin.com/crdt/updatedAt': ['2020-01-02T00:00:00.000Z'],
        });
    });

    it('keeps unknown data when the url changes', async () => {
        // Arrange
        const documentUrl = 'solid://tasks/learn-solid';

        await engine.createDocument(
            documentUrl,
            await turtleToQuads(`
                @prefix schema: <https://schema.org/> .

                <${documentUrl}#it>
                    a schema:Action, schema:CreativeWork ;
                    schema:name "Learn Solid" ;
                    schema:keywords "solid", "learning" .
            `),
        );

        const task = await Task.findOrFail(`${documentUrl}#it`);

        // Act
        await task.migrateSchema(TaskICalSchema);

        // Assert
        const quads = await documentQuads(documentUrl);

        expect(subjectStatements(quads, `${documentUrl}#it`)).toEqual({});
        expect(subjectStatements(quads, `${documentUrl}#task`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${ICAL}Vtodo`, expandIRI('schema:CreativeWork')],
            [`${ICAL}summary`]: ['Learn Solid'],
            [expandIRI('schema:keywords')]: ['learning', 'solid'],
        });
    });

    it('keeps unknown data when the url does not change', async () => {
        // Arrange
        const documentUrl = 'solid://tasks/learn-solid';
        const TargetSchema = defineSchema(TaskICalSchema, {
            rdfDefaultResourceHash: 'it',
            fields: { priority: z.number().rdfProperty('priority').optional() },
        });

        await engine.createDocument(
            documentUrl,
            await turtleToQuads(`
                @prefix schema: <https://schema.org/> .
                @prefix ical: <${ICAL}> .

                <${documentUrl}#it>
                    a schema:Action ;
                    schema:name "Learn Solid" ;
                    schema:keywords "solid" ;
                    ical:priority 1 .
            `),
        );

        const task = await Task.findOrFail(`${documentUrl}#it`);

        // Act
        const migrated = await task.migrateSchema(TargetSchema);

        // Assert
        const quads = await documentQuads(documentUrl);

        expect(migrated.priority).toEqual(1);
        expect(subjectStatements(quads, `${documentUrl}#it`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${ICAL}Vtodo`],
            [`${ICAL}summary`]: ['Learn Solid'],
            [`${ICAL}priority`]: ['1'],
            [expandIRI('schema:keywords')]: ['solid'],
        });
    });

    it('keeps operations for unknown properties', async () => {
        // Arrange

        class TaskWithKeywords extends defineSchema(MigratingTask, {
            fields: { keywords: z.array(z.string()).default([]) },
        }) {}

        bootModels({ TaskWithKeywords });

        const taskWithKeywords = await TaskWithKeywords.create({ name: 'Learn Solid' });

        vi.advanceTimersByTime(1000);
        await taskWithKeywords.update({ keywords: ['solid'] });

        const documentUrl = taskWithKeywords.requireDocumentUrl();
        const task = await MigratingTask.findOrFail(taskWithKeywords.url);

        // Act
        const migrated = await task.migrateSchema(MigratingTaskICalSchema);

        // Assert
        const quads = await documentQuads(documentUrl);
        const keywordsOperations = (required(migrated.operations) as PropertyOperation[]).filter(
            (operation) => operation.property === expandIRI('schema:keywords'),
        );

        expect(subjectStatements(quads, `${documentUrl}#task`)).toMatchObject({
            [expandIRI('schema:keywords')]: ['solid'],
        });
        expect(keywordsOperations).toHaveLength(1);
        expect(keywordsOperations[0]?.resourceUrl).toEqual(`${documentUrl}#task`);
    });

    it('keeps unchanged values with the Solid engine', async () => {
        // Arrange
        const documentUrl = 'https://alice.example/tasks/learn-solid';
        const turtle = `
            @prefix schema: <https://schema.org/> .

            <#it> a schema:Action ; schema:name "Learn Solid" ; schema:object <../projects/solid#it> .
        `;
        const TargetSchema = defineSchema(Task, {
            rdfContexts: { ical: ICAL },
            rdfClasses: ['Action', 'ical:Vtodo'],
            fields: { name: z.string().rdfProperties(['name', 'ical:summary']) },
        });
        const RemoteTask = remote(Task);

        FakeServer.respondWith(documentUrl, (request) =>
            request.method === 'GET' ? FakeResponse.success(turtle) : FakeResponse.success(),
        );

        const task = await RemoteTask.findOrFail(`${documentUrl}#it`);

        // Act
        const migrated = await task.migrateSchema(TargetSchema);

        // Assert
        expect(migrated).toBeInstanceOf(RemoteTask);
        expect(migrated.url).toEqual(`${documentUrl}#it`);
        expect(FakeServer.getRequest('PATCH', documentUrl)?.body).toEqualSparql(`
            INSERT DATA {
                @prefix ical: <${ICAL}> .

                <#it> a ical:Vtodo ; ical:summary "Learn Solid" .
            }
        `);
    });

    it('fails with invalid attributes', async () => {
        // Arrange
        const RequiredSchema = defineSchema(TaskICalSchema, { fields: { priority: z.number() } });
        const task = await Task.create({ name: 'Learn Solid' });
        const turtle = quadsToTurtle(await documentQuads(task.requireDocumentUrl()));

        // Act & Assert
        await expect(task.migrateSchema(RequiredSchema)).rejects.toThrow(InvalidAttributesError);
        expect(quadsToTurtle(await documentQuads(task.requireDocumentUrl()))).toEqualTurtle(turtle);
    });

    it('reuses migrated models', async () => {
        // Arrange
        const first = await Task.create({ name: 'Learn Solid' });
        const second = await Task.create({ name: 'Write docs' });

        // Act
        const firstMigrated = await first.migrateSchema(TaskICalSchema);
        const secondMigrated = await second.migrateSchema(TaskICalSchema);

        bootModels({ Task }, { reset: true });

        const third = await Task.create({ name: 'Publish' });
        const thirdMigrated = await third.migrateSchema(TaskICalSchema);

        // Assert
        expect(firstMigrated.static()).toBe(secondMigrated.static());
        expect(thirdMigrated.static()).not.toBe(firstMigrated.static());
    });

    it('preserves custom casts when migrating schemas', async () => {
        // Arrange

        const TargetSchema = defineSchema(TaskWithCasts, { rdfDefaultResourceHash: 'task' });
        const task = await TaskWithCasts.create({
            name: 'Learn Solid',
            completed: true,
            priority: 'high',
            tags: ['solid', 'rdf'],
        });

        vi.advanceTimersByTime(1000);

        const documentUrl = task.requireDocumentUrl();
        const freshTask = await TaskWithCasts.findOrFail(task.url);

        // Act
        const migrated = await freshTask.migrateSchema(TargetSchema);

        // Assert
        const quads = await documentQuads(documentUrl);

        expect(migrated.url).toEqual(`${documentUrl}#task`);
        expect(migrated.completed).toBe(true);
        expect(migrated.priority).toBe('high');
        expect(migrated.tags).toEqual(['rdf', 'solid']);
        expect(subjectStatements(quads, `${documentUrl}#task`)).toEqual({
            'http://www.w3.org/1999/02/22-rdf-syntax-ns#type': [`${SCHEMA}Action`],
            [`${SCHEMA}name`]: ['Learn Solid'],
            [`${SCHEMA}actionStatus`]: [STATUS_COMPLETED],
            [`${ICAL}priority`]: ['1'],
            [`${SCHEMA}keywords`]: ['rdf,solid'],
        });
    });

    it('preserves translations and untagged literals during migration', async () => {
        // Arrange
        const SourceMovie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            timestamps: false,
            fields: {
                name: z.string(),
                description: z.string().optional(),
            },
        });
        const TargetMovie = defineSchema({
            rdfContext: SCHEMA,
            rdfClass: 'Movie',
            rdfDefaultResourceHash: 'movie',
            timestamps: false,
            fields: {
                name: z.string().rdfProperty('alternateName'),
                description: z.string().rdfLanguage('en').optional(),
            },
        });

        bootModels({ SourceMovie });

        const movie = new SourceMovie({ name: 'Spirited Away', description: 'An untagged description' });

        movie.setAttributeTranslation('name', 'es', 'El viaje de Chihiro');
        movie.setAttributeTranslation('name', 'ja', '千と千尋の神隠し');
        await movie.save();

        const documentUrl = movie.requireDocumentUrl();
        const freshMovie = await SourceMovie.findOrFail(movie.requireUrl());

        // Act
        const migrated = await freshMovie.migrateSchema(TargetMovie);

        // Assert
        const quads = await documentQuads(documentUrl);
        const migratedNameTerms = quads
            .filter(
                (quad) =>
                    quad.subject.value === `${documentUrl}#movie` && quad.predicate.value === `${SCHEMA}alternateName`,
            )
            .map((quad) => serializeTerm(quad.object))
            .sort();
        const migratedDescriptionTerms = quads
            .filter(
                (quad) =>
                    quad.subject.value === `${documentUrl}#movie` && quad.predicate.value === `${SCHEMA}description`,
            )
            .map((quad) => serializeTerm(quad.object));

        expect(migrated.name).toBe('Spirited Away');
        expect(migrated.getAttributeTranslations('name')).toEqual({
            '@none': 'Spirited Away',
            es: 'El viaje de Chihiro',
            ja: '千と千尋の神隠し',
        });
        expect(migrated.getAttributeTranslations('description')).toEqual({
            '@none': 'An untagged description',
        });
        expect(migratedNameTerms).toEqual(
            ['"Spirited Away"', '"El viaje de Chihiro"@es', '"千と千尋の神隠し"@ja'].sort(),
        );
        expect(migratedDescriptionTerms).toEqual(['"An untagged description"']);
    });

    function subjectStatements(quads: Quad[], subject: string): Record<string, string[]> {
        const statements: Record<string, string[]> = {};

        for (const quad of quads) {
            if (quad.subject.value !== subject) {
                continue;
            }

            (statements[quad.predicate.value] ??= []).push(quad.object.value);
        }

        for (const values of Object.values(statements)) {
            values.sort();
        }

        return statements;
    }

    async function documentQuads(documentUrl: string): Promise<Quad[]> {
        return (await engine.readDocument(documentUrl)).getQuads();
    }
});
