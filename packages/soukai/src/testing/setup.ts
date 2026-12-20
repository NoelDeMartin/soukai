import 'fake-indexeddb/auto';
import '@noeldemartin/testing/setup-vitest';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach } from 'vite-plus/test';

beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
});
