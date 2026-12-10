import { FakeServer, fakeDocumentUrl } from '@noeldemartin/testing';
import TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import { useSolidEngine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it } from 'vite-plus/test';

describe('DocumentContainsManyRelation', () => {
    useSolidEngine();

    it('loads documents models', async () => {
        // Arrange
        const typeIndexUrl = fakeDocumentUrl();

        FakeServer.respondOnce(
            typeIndexUrl,
            `
                @prefix solid: <http://www.w3.org/ns/solid/terms#> .
                @prefix schema: <https://schema.org/> .

                <>
                    a solid:TypeIndex ;
                    a solid:ListedDocument.

                <#movies> a solid:TypeRegistration;
                    solid:forClass schema:Movie;
                    solid:instanceContainer </movies>.

                <#recipes> a solid:TypeRegistration;
                    solid:forClass schema:Recipe;
                    solid:instanceContainer </recipes>.
            `,
        );

        // Act
        const typeIndex = await TypeIndex.find(typeIndexUrl);

        // Assert
        expect(FakeServer.fetch).toHaveBeenCalledTimes(1);

        expect(typeIndex).not.toBeNull();
        expect(typeIndex?.registrations).toHaveLength(2);
    });

    it('loads models when calling load() directly', async () => {
        // Arrange
        const typeIndexUrl = fakeDocumentUrl();
        const turtle = `
            @prefix solid: <http://www.w3.org/ns/solid/terms#> .
            @prefix schema: <https://schema.org/> .

            <>
                a solid:TypeIndex ;
                a solid:ListedDocument.

            <#movies> a solid:TypeRegistration;
                solid:forClass schema:Movie;
                solid:instanceContainer </movies>.
        `;

        FakeServer.respondOnce(typeIndexUrl, turtle);
        FakeServer.respondOnce(typeIndexUrl, turtle);

        const typeIndex = await TypeIndex.findOrFail(typeIndexUrl);

        typeIndex.relatedRegistrations.unload();

        // Act
        const loaded = await typeIndex.relatedRegistrations.load();

        // Assert
        expect(loaded).toHaveLength(1);
        expect(typeIndex.registrations).toHaveLength(1);

        // Arrange - Reload with unsaved drafts
        FakeServer.respondOnce(typeIndexUrl, turtle);

        const draft = typeIndex.relatedRegistrations.attach({ forClass: ['https://schema.org/Book'] });

        // Act - Reload with unsaved drafts
        await typeIndex.relatedRegistrations.load();

        // Assert - Reload with unsaved drafts
        expect(typeIndex.registrations).toContain(draft);
    });

    it('detaches models by URL', async () => {
        // Arrange
        const typeIndexUrl = fakeDocumentUrl();

        FakeServer.respondOnce(
            typeIndexUrl,
            `
                @prefix solid: <http://www.w3.org/ns/solid/terms#> .
                @prefix schema: <https://schema.org/> .

                <>
                    a solid:TypeIndex ;
                    a solid:ListedDocument.

                <#movies> a solid:TypeRegistration;
                    solid:forClass schema:Movie;
                    solid:instanceContainer </movies>.
            `,
        );

        const typeIndex = await TypeIndex.findOrFail(typeIndexUrl);
        const registration = typeIndex.registrations![0]!;

        // Act
        const detached = typeIndex.relatedRegistrations.detach(registration.requireUrl(), { delete: true });

        // Assert
        expect(detached).toHaveLength(1);
        expect(typeIndex.registrations).toHaveLength(0);
    });
});
