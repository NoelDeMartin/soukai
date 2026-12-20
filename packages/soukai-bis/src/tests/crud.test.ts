import { faker } from '@noeldemartin/faker';
import { FakeResponse, FakeServer, fakeContainerUrl, fakeDocumentUrl, fakeUniqueValues } from '@noeldemartin/testing';
import { escapeRegexText } from '@noeldemartin/utils';
import { bootModels } from 'soukai-bis/models/registry';
import { defineSchema } from 'soukai-bis/models/schema';
import Show from 'soukai-bis/testing/stubs/Show';
import User from 'soukai-bis/testing/stubs/User';
import { useSolidEngine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it } from 'vite-plus/test';
import z from 'zod';

describe('CRUD', () => {
    useSolidEngine();

    it('Creates models', async () => {
        // Arrange
        const name = faker.name.firstName();
        const age = faker.datatype.number({ min: 18, max: 99 });

        FakeServer.respondOnce('*', FakeResponse.notFound()); // Check if document exists
        FakeServer.respondOnce('*', FakeResponse.created()); // Create document

        // Act
        const user = await User.create({ name, age });

        // Assert
        expect(user.metadata).not.toBeNull();
        expect(user.createdAt).toBeInstanceOf(Date);
        expect(user.updatedAt).toBeInstanceOf(Date);

        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix schema: <https://schema.org/> .
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <>
                    foaf:primaryTopic <#it> .

                <#it>
                    a foaf:Person ;
                    foaf:name "${name}" ;
                    foaf:age ${age} ;
                    schema:mainEntityOfPage <> .

                <#it-metadata>
                    a crdt:Metadata ;
                    crdt:resource <#it> ;
                    crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                    crdt:updatedAt "[[.*]]"^^xsd:dateTime .
            }
        `);
    });

    it('Creates models with unique urls', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const documentUrl = `${containerUrl}the-office`;

        FakeServer.respondOnce(documentUrl, '<#it> a <https://schema.org/TVSeries> .'); // Check if document exists
        FakeServer.respondOnce('*', FakeResponse.notFound()); // Check if unique document exists
        FakeServer.respondOnce('*', FakeResponse.created()); // Create unique document

        // Act
        const show = await Show.createAt(containerUrl, { name: 'The Office' });

        // Assert
        expect(show.requireDocumentUrl()).toMatch(new RegExp(`^${escapeRegexText(documentUrl)}-[\\w-]+$`));
        expect(FakeServer.fetch).toHaveBeenCalledTimes(3);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(3, show.requireDocumentUrl(), expect.anything());
    });

    it('Creates models in containers', async () => {
        // Arrange
        const name = faker.name.firstName();
        const containerUrl = fakeContainerUrl();
        const assignedDocumentUrl = `${containerUrl}assigned`;

        FakeServer.respondOnce(containerUrl, FakeResponse.created('', { Location: assignedDocumentUrl }));

        // Act
        const user = await new User({ name }).save({ containerUrl, postToContainer: true });

        // Assert
        const request = FakeServer.getRequest('POST', containerUrl);

        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);
        expect(user.url).toEqual(`${assignedDocumentUrl}#it`);
        expect(user.metadata?.url).toEqual(`${assignedDocumentUrl}#it-metadata`);
        expect(user.metadata?.resourceUrl).toEqual(user.url);
        expect(user.exists()).toBe(true);
        expect(request?.headers).toEqual(expect.objectContaining({ Slug: expect.any(String) }));
        expect(request?.body).toEqualTurtle(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix schema: <https://schema.org/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <>
                foaf:primaryTopic <#it> .

            <#it>
                a foaf:Person ;
                foaf:name "${name}" ;
                schema:mainEntityOfPage <> .

            <#it-metadata>
                a crdt:Metadata ;
                crdt:resource <#it> ;
                crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                crdt:updatedAt "[[.*]]"^^xsd:dateTime .
        `);
    });

    it('Creates models in containers with same-document relations', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const assignedDocumentUrl = `${containerUrl}assigned`;
        const show = new Show({ name: 'The Office' });
        const season = show.relatedSeasons.attach({});

        FakeServer.respondOnce(containerUrl, FakeResponse.created('', { Location: assignedDocumentUrl }));

        // Act
        await show.save({ containerUrl, postToContainer: true });

        // Assert
        const request = FakeServer.getRequest('POST', containerUrl);

        expect(show.requireDocumentUrl()).toEqual(assignedDocumentUrl);
        expect(show.metadata?.requireDocumentUrl()).toEqual(assignedDocumentUrl);
        expect(show.metadata?.resourceUrl).toEqual(show.url);
        expect(season.requireDocumentUrl()).toEqual(assignedDocumentUrl);
        expect(season.metadata?.requireDocumentUrl()).toEqual(assignedDocumentUrl);
        expect(season.metadata?.resourceUrl).toEqual(season.url);
        expect(show.seasonUrls).toEqual([season.url]);
        expect(request?.body).not.toContain(containerUrl);
    });

    it('Creates models in containers with relations in other documents', async () => {
        // Arrange
        const containerUrl = fakeContainerUrl();
        const assignedDocumentUrl = `${containerUrl}assigned`;
        const user = new User({ name: 'Alice' });
        const post = user.relatedPosts.attach({ title: 'Hello World' });

        FakeServer.respondOnce(containerUrl, FakeResponse.created('', { Location: assignedDocumentUrl }));
        FakeServer.respondOnce('*', FakeResponse.notFound()); // Check if post document exists
        FakeServer.respondOnce('*', FakeResponse.created()); // Create post document

        // Act
        await user.save({ containerUrl, postToContainer: true });
        await post.save();

        // Assert
        expect(user.requireDocumentUrl()).toEqual(assignedDocumentUrl);
        expect(post.authorUrl).toEqual(user.url);
        expect(FakeServer.fetchSpy.mock.calls[2]?.[1]?.body).toContain(`<${assignedDocumentUrl}#it>`);
    });

    it('Creates models without minting urls', async () => {
        // Arrange
        class Stub extends defineSchema({
            mintsUrls: false,
            rdfContext: 'https://schema.org/',
            fields: {
                name: z.string().useAsSlug(),
            },
        }) {}

        bootModels({ Stub });

        const containerUrl = fakeContainerUrl();
        const assignedDocumentUrl = `${containerUrl}assigned`;

        FakeServer.respondOnce(containerUrl, FakeResponse.created('', { Location: assignedDocumentUrl }));

        // Act
        const stub = await Stub.createAt(containerUrl, { name: 'Alice' });

        // Assert
        const request = FakeServer.getRequest('POST', containerUrl);

        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);
        expect(request).toBeDefined();
        expect(request?.headers).not.toHaveProperty('Slug');
        expect(request?.body).toEqualTurtle(`
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix schema: <https://schema.org/> .
            @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

            <>
                foaf:primaryTopic <#it> .

            <#it>
                a schema:Stub ;
                schema:name "Alice" ;
                schema:mainEntityOfPage <> .

            <#it-metadata>
                a crdt:Metadata ;
                crdt:resource <#it> ;
                crdt:createdAt "[[.*]]"^^xsd:dateTime ;
                crdt:updatedAt "[[.*]]"^^xsd:dateTime .
        `);
        expect(stub.url).toEqual(`${assignedDocumentUrl}#it`);
        expect(stub.metadata?.resourceUrl).toEqual(stub.url);
        expect(stub.exists()).toBe(true);
    });

    it('Updates models', async () => {
        // Arrange
        const [name, newName] = fakeUniqueValues(() => faker.name.firstName(), 2);
        const age = faker.datatype.number({ min: 18, max: 99 });
        const documentUrl = fakeDocumentUrl();
        const createdAt = new Date(Date.now() - 1000);
        const user = new User({ url: `${documentUrl}#it`, name, age }, { exists: true });

        user.metadata?.setAttribute('url', `${documentUrl}#it-metadata`);
        user.metadata?.setAttribute('createdAt', createdAt);
        user.metadata?.setAttribute('updatedAt', createdAt);
        user.metadata?.setExists(true);
        user.metadata?.cleanDirty();

        FakeServer.respondOnce(
            documentUrl,
            `
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix crdt: <https://vocab.noeldemartin.com/crdt/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <#it>
                    a foaf:Person ;
                    foaf:name "${name}" ;
                    foaf:age ${age} .

                <#it-metadata>
                    a crdt:Metadata ;
                    crdt:resource <#it> ;
                    crdt:createdAt "${user.createdAt?.toISOString()}"^^xsd:dateTime ;
                    crdt:updatedAt "${user.updatedAt?.toISOString()}"^^xsd:dateTime .
            `,
        ); // GET document for update (SolidEngine reads it first to diff)
        FakeServer.respondOnce(documentUrl, FakeResponse.success()); // PATCH document

        // Act
        await user.update({ name: newName });

        // Assert
        expect(user.name).toBe(newName);
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);

        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            DELETE DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${name}" .
                <#it-metadata> <https://vocab.noeldemartin.com/crdt/updatedAt>
                    "${createdAt?.toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
            } ;
            INSERT DATA {
                <#it> <http://xmlns.com/foaf/0.1/name> "${newName}" .
                <#it-metadata> <https://vocab.noeldemartin.com/crdt/updatedAt>
                    "[[.*]]"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
            }
        `);
    });

    it('Reads single models', async () => {
        // Arrange
        const name = faker.name.firstName();
        const age = faker.datatype.number({ min: 18, max: 99 });
        const documentUrl = fakeDocumentUrl();

        FakeServer.respondOnce(
            documentUrl,
            `
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

                <#it>
                    a foaf:Person ;
                    foaf:name "${name}" ;
                    foaf:age ${age} .
            `,
        );

        // Act
        const user = await User.find(`${documentUrl}#it`);

        // Assert
        expect(user).toBeInstanceOf(User);
        expect(user?.url).toEqual(`${documentUrl}#it`);
        expect(user?.name).toEqual(name);
        expect(user?.age).toEqual(age);
    });

    it('Deletes models', async () => {
        // Arrange
        const name = faker.name.firstName();
        const age = faker.datatype.number({ min: 18, max: 99 });
        const documentUrl = fakeDocumentUrl();
        const user = new User({ url: `${documentUrl}#it`, name, age }, { exists: true });

        FakeServer.respondOnce(documentUrl, await user.toTurtle()); // GET document
        FakeServer.respondOnce(documentUrl, FakeResponse.success()); // DELETE document

        // Act
        await user.delete();

        // Assert
        expect(user.exists()).toBe(false);
        expect(FakeServer.fetch).toHaveBeenCalledTimes(2);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            2,
            documentUrl,
            expect.objectContaining({
                method: 'DELETE',
            }),
        );
    });

    it('Deletes primary model and its document links in shared documents', async () => {
        // Arrange
        const documentUrl = fakeDocumentUrl();
        const alice = new User({ url: `${documentUrl}#alice`, name: 'Alice' }, { exists: true });
        const documentTurtle = `
            @prefix foaf: <http://xmlns.com/foaf/0.1/> .
            @prefix schema: <https://schema.org/> .

            <>
                foaf:primaryTopic <#alice> .

            <#alice>
                a foaf:Person ;
                foaf:name "Alice" ;
                schema:mainEntityOfPage <> .

            <#bob>
                a foaf:Person ;
                foaf:name "Bob" .
        `;

        FakeServer.respondOnce(documentUrl, documentTurtle); // GET for delete check
        FakeServer.respondOnce(documentUrl, documentTurtle); // GET for updateDocument
        FakeServer.respondOnce(documentUrl, FakeResponse.success()); // PATCH

        // Act
        await alice.delete();

        // Assert
        expect(alice.exists()).toBe(false);
        expect(FakeServer.fetch).toHaveBeenCalledTimes(3);
        expect(FakeServer.fetch).toHaveBeenNthCalledWith(
            3,
            documentUrl,
            expect.objectContaining({
                method: 'PATCH',
            }),
        );
        expect(FakeServer.fetchSpy.mock.calls[2]?.[1]?.body).toEqualSparql(`
            DELETE DATA {
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix schema: <https://schema.org/> .

                <> foaf:primaryTopic <#alice> .

                <#alice>
                    a foaf:Person ;
                    foaf:name "Alice" ;
                    schema:mainEntityOfPage <> .
            }
        `);
    });

    it('Configures rdfDocumentLinks in schema when creating Solid documents', async () => {
        // Arrange
        class DefaultLinkModel extends defineSchema({
            rdfContext: 'https://schema.org/',
            rdfClass: 'Thing',
            timestamps: false,
            fields: { name: z.string() },
        }) {}

        class DisabledLinkModel extends defineSchema(DefaultLinkModel, {
            rdfDocumentLinks: false,
        }) {}

        class InheritedDisabledModel extends defineSchema(DisabledLinkModel, {}) {}

        class ReenabledLinkModel extends defineSchema(DisabledLinkModel, {
            rdfDocumentLinks: true,
        }) {}

        class DirectionalLinkModel extends defineSchema(DefaultLinkModel, {
            rdfDocumentLinks: {
                documentToResource: ['schema:mainEntity'],
                resourceToDocument: ['foaf:isPrimaryTopicOf', 'schema:mainEntityOfPage'],
            },
        }) {}

        class HashlessModel extends defineSchema(DefaultLinkModel, {
            rdfDefaultResourceHash: '',
        }) {}

        bootModels({
            DefaultLinkModel,
            DisabledLinkModel,
            InheritedDisabledModel,
            ReenabledLinkModel,
            DirectionalLinkModel,
            HashlessModel,
        });

        for (let i = 0; i < 5; i++) {
            FakeServer.respondOnce('*', FakeResponse.notFound());
            FakeServer.respondOnce('*', FakeResponse.created());
        }

        // Act
        await DisabledLinkModel.create({ name: 'Disabled' });
        await InheritedDisabledModel.create({ name: 'Inherited' });
        await ReenabledLinkModel.create({ name: 'Reenabled' });
        await DirectionalLinkModel.create({ name: 'Directional' });
        await HashlessModel.create({ name: 'Hashless' });

        // Assert
        expect(FakeServer.fetchSpy.mock.calls[1]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix schema: <https://schema.org/> .

                <#it>
                    a schema:Thing ;
                    schema:name "Disabled" .
            }
        `);

        expect(FakeServer.fetchSpy.mock.calls[3]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix schema: <https://schema.org/> .

                <#it>
                    a schema:Thing ;
                    schema:name "Inherited" .
            }
        `);

        expect(FakeServer.fetchSpy.mock.calls[5]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix schema: <https://schema.org/> .

                <>
                    foaf:primaryTopic <#it> .

                <#it>
                    a schema:Thing ;
                    schema:name "Reenabled" ;
                    schema:mainEntityOfPage <> .
            }
        `);

        expect(FakeServer.fetchSpy.mock.calls[7]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix foaf: <http://xmlns.com/foaf/0.1/> .
                @prefix schema: <https://schema.org/> .

                <>
                    schema:mainEntity <#it> .

                <#it>
                    a schema:Thing ;
                    schema:name "Directional" ;
                    foaf:isPrimaryTopicOf <> ;
                    schema:mainEntityOfPage <> .
            }
        `);

        expect(FakeServer.fetchSpy.mock.calls[9]?.[1]?.body).toEqualSparql(`
            INSERT DATA {
                @prefix schema: <https://schema.org/> .

                <>
                    a schema:Thing ;
                    schema:name "Hashless" .
            }
        `);
    });
});
