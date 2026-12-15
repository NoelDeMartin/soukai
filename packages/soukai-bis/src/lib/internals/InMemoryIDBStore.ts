import { PromisedValue } from '@noeldemartin/utils';
import type { IndexKey, StoreKey, StoreNames } from 'idb';
import { getNamespace } from 'soukai-bis/lib/namespace';

import SoukaiIndexedDB from './SoukaiIndexedDB';
import type { SoukaiIndexedDBSchema } from './SoukaiIndexedDB';

type InMemoryIDBStoreMessage<TValue> =
    | { type: 'set'; key: string; value: TValue }
    | { type: 'delete'; key: string }
    | { type: 'clear' };

export default class InMemoryIDBStore<
    // oxlint-disable-next-line typescript/no-redundant-type-constituents
    TStoreName extends keyof SoukaiIndexedDBSchema & StoreNames<SoukaiIndexedDBSchema>,
> {
    private cache: PromisedValue<Map<string, SoukaiIndexedDBSchema[TStoreName]['value']>> | null = null;
    private listening = false;
    private channel: BroadcastChannel | null = null;

    constructor(private storeName: TStoreName) {}

    public async get(
        key: SoukaiIndexedDBSchema[TStoreName]['key'],
    ): Promise<SoukaiIndexedDBSchema[TStoreName]['value'] | undefined> {
        const cache = await this.getCache();

        return cache.get(this.inMemoryKey(key));
    }

    public async set(
        key: SoukaiIndexedDBSchema[TStoreName]['key'],
        value: SoukaiIndexedDBSchema[TStoreName]['value'],
    ): Promise<void> {
        await this.batch({ set: [[key, value]] });
    }

    public async values(): Promise<SoukaiIndexedDBSchema[TStoreName]['value'][]> {
        const cache = await this.getCache();

        return Array.from(cache.values());
    }

    public async batch(changes: {
        set?: [SoukaiIndexedDBSchema[TStoreName]['key'], SoukaiIndexedDBSchema[TStoreName]['value']][];
        delete?: SoukaiIndexedDBSchema[TStoreName]['key'][];
    }): Promise<void> {
        const sets = changes.set ?? [];
        const deletes = changes.delete ?? [];

        if (sets.length === 0 && deletes.length === 0) {
            return;
        }

        try {
            const connection = await SoukaiIndexedDB.connect();
            const transaction = connection.transaction(this.storeName, 'readwrite');
            const store = transaction.objectStore(this.storeName);

            await Promise.all([
                ...sets.map(([, value]) => store.put(value)),
                ...deletes.map((key) => store.delete(key)),
            ]);
            await transaction.done;

            const cache = await this.getCache();

            for (const [key, value] of sets) {
                const inMemoryKey = this.inMemoryKey(key);

                cache.set(inMemoryKey, value);
                this.broadcast({ type: 'set', key: inMemoryKey, value });
            }

            for (const key of deletes) {
                const inMemoryKey = this.inMemoryKey(key);

                cache.delete(inMemoryKey);
                this.broadcast({ type: 'delete', key: inMemoryKey });
            }
        } catch (error) {
            this.cache = null;

            throw error;
        }
    }

    public async clear(): Promise<void> {
        this.cache = null;
        const connection = await SoukaiIndexedDB.connect();
        const transaction = connection.transaction(this.storeName, 'readwrite');
        const store = transaction.objectStore(this.storeName);

        await store.clear();
        await transaction.done;

        this.broadcast({ type: 'clear' });
    }

    private getCache(): PromisedValue<Map<string, SoukaiIndexedDBSchema[TStoreName]['value']>> {
        if (!this.listening) {
            this.listening = true;

            SoukaiIndexedDB.listeners.add({ onCleared: () => (this.cache = null) });
            this.listenBroadcasts();
        }

        if (!this.cache) {
            this.cache = new PromisedValue();

            // oxlint-disable-next-line typescript/no-floating-promises
            this.initializeCache(this.cache);
        }

        return this.cache;
    }

    private async initializeCache(
        promised: PromisedValue<Map<string, SoukaiIndexedDBSchema[TStoreName]['value']>>,
    ): Promise<void> {
        try {
            const cacheMap = new Map<string, SoukaiIndexedDBSchema[TStoreName]['value']>();
            const connection = await SoukaiIndexedDB.connect();
            const transaction = connection.transaction(this.storeName, 'readonly');
            const store = transaction.objectStore(this.storeName);

            let cursor = await store.openCursor();

            while (cursor) {
                cacheMap.set(this.inMemoryKey(cursor.key), cursor.value);

                cursor = await cursor.continue();
            }

            promised.resolve(cacheMap);
        } catch (error) {
            this.cache = null;

            promised.reject(error instanceof Error ? error : new Error(String(error)));
        }
    }

    private listenBroadcasts(): void {
        if (typeof BroadcastChannel === 'undefined') {
            return;
        }

        this.channel = new BroadcastChannel(`soukai:${getNamespace()}:${this.storeName}`);
        this.channel.addEventListener('message', ({ data }) => this.applyBroadcast(data));

        (this.channel as BroadcastChannel & { unref?(): void }).unref?.();
    }

    private broadcast(message: InMemoryIDBStoreMessage<SoukaiIndexedDBSchema[TStoreName]['value']>): void {
        this.channel?.postMessage(message);
    }

    private applyBroadcast(message: InMemoryIDBStoreMessage<SoukaiIndexedDBSchema[TStoreName]['value']>): void {
        if (message.type === 'clear') {
            this.cache = null;

            return;
        }

        void this.cache?.then(
            (cache) => (message.type === 'set' ? cache.set(message.key, message.value) : cache.delete(message.key)),
            () => null,
        );
    }

    private inMemoryKey(
        // oxlint-disable-next-line typescript/no-explicit-any
        key: IndexKey<SoukaiIndexedDBSchema, TStoreName, any> | StoreKey<SoukaiIndexedDBSchema, TStoreName>,
    ): string {
        if (Array.isArray(key)) {
            return key.join(':');
        }

        return String(key);
    }
}
