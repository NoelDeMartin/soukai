import { Semaphore, facade, objectWithout, urlRoute } from '@noeldemartin/utils';
import InMemoryIDBStore from 'soukai-bis/lib/internals/InMemoryIDBStore';
import SoukaiIndexedDB from 'soukai-bis/lib/internals/SoukaiIndexedDB';
import { requireSafeContainerUrl } from 'soukai-bis/lib/internals/urls';
import { getSchema } from 'soukai-bis/models/internals/model';
import { getBootedModels } from 'soukai-bis/models/registry';
import type { SchemaComputedAttributeDefinition } from 'soukai-bis/models/schema';
import type { ModelWithUrl } from 'soukai-bis/models/types';

export class ComputedAttributesCache {
    private store = new InMemoryIDBStore('computedAttributes');
    private writeSemaphore = new Semaphore(1);

    public async set<T extends ModelWithUrl>(model: T, name: string, value: unknown): Promise<void> {
        await this.writeSemaphore.run(async () => {
            const key: [string, string] = [model.static().modelName, model.url];
            const existing = await this.store.get(key);
            const document = {
                url: model.url,
                model: model.static().modelName,
                ...existing,
                [name]: value,
            };

            await this.store.set(key, document);
        });
    }

    public async get<TModel extends ModelWithUrl, TValue>(model: TModel, name: string): Promise<TValue | undefined> {
        const document = await this.store.get([model.static().modelName, model.url]);

        return document ? (document[name] as TValue) : undefined;
    }

    public async invalidate(options: { documentUrls: string[] }): Promise<void> {
        if (options.documentUrls.length === 0) {
            return;
        }

        await this.writeSemaphore.run(async () => {
            const updatedEntries: [[string, string], Awaited<ReturnType<typeof this.store.values>>[number]][] = [];
            const deletedKeys: [string, string][] = [];

            for (const entry of await this.store.values()) {
                const { model, url: entryUrl, ...attributes } = entry;
                const modelClass = getBootedModels().get(model);

                if (!modelClass) {
                    continue;
                }

                const attributeKeys = Object.keys(attributes);
                const invalidatedAttributes = attributeKeys.filter((attribute) => {
                    const definition = getSchema(modelClass).computed[attribute];

                    return !!definition && this.shouldInvalidateCache(definition, entryUrl, options.documentUrls);
                });

                if (invalidatedAttributes.length === 0) {
                    continue;
                }

                invalidatedAttributes.length === attributeKeys.length
                    ? deletedKeys.push([model, entryUrl])
                    : updatedEntries.push([
                          [model, entryUrl],
                          objectWithout(entry, invalidatedAttributes) as typeof entry,
                      ]);
            }

            await this.store.batch({ set: updatedEntries, delete: deletedKeys });
        });
    }

    public async close(): Promise<void> {
        await SoukaiIndexedDB.close();
    }

    public async clear(): Promise<void> {
        await this.writeSemaphore.run(() => this.store.clear());
    }

    private shouldInvalidateCache(
        definition: SchemaComputedAttributeDefinition,
        entryUrl: string,
        affectedDocumentUrls: string[],
    ): boolean {
        switch (definition.invalidationStrategy) {
            case 'document':
                return affectedDocumentUrls.includes(urlRoute(entryUrl));
            case 'container': {
                const containerUrl = requireSafeContainerUrl(entryUrl);

                return affectedDocumentUrls.some((url) => url.startsWith(containerUrl));
            }
        }
    }
}

export default facade(ComputedAttributesCache);
