import { ListenersManager, PromisedValue, facade } from '@noeldemartin/utils';
import type { Listeners } from '@noeldemartin/utils';
import { deleteDB, openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import type { DocumentLocalChanges, LocalDocumentStatus, LocalFile } from 'soukai-bis/engines/LocalEngine';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import type { IDBGraph } from 'soukai-bis/lib/internals/idb-quads';
import { getNamespace } from 'soukai-bis/lib/namespace';

export interface LocalDocumentChanges extends DocumentLocalChanges {
    documentUrl: string;
    containerUrl: string;
}

export interface LocalDocument {
    url: string;
    containerUrl: string;
    resources: IDBGraph;
    lastModifiedAt?: Date | null;
    status?: LocalDocumentStatus;
}

export interface LocalDocumentSnapshot {
    key: string;
    documentUrl: string;
    containerUrl: string;
    data: unknown;
}

export interface LocalDocumentRevision {
    url: string;
    revision: number;
}

export interface LocalFileContents {
    url: string;
    data: ArrayBuffer;
}

export interface SoukaiIndexedDBListener {
    onCleared?(): unknown;
}

export interface SoukaiIndexedDBSchema extends DBSchema {
    documents: {
        key: string;
        value: LocalDocument;
        indexes: {
            containerUrl: string;
            lastModifiedAt: Date;
            status: LocalDocumentStatus;
        };
    };
    containers: {
        key: string;
        value: {
            url: string;
        };
    };
    localChanges: {
        key: string;
        value: LocalDocumentChanges;
        indexes: {
            containerUrl: string;
        };
    };
    files: {
        key: string;
        value: LocalFile;
        indexes: {
            containerUrl: string;
        };
    };
    fileContents: {
        key: string;
        value: LocalFileContents;
    };
    snapshots: {
        key: [string, string];
        value: LocalDocumentSnapshot;
        indexes: {
            documentUrl: string;
            containerUrl: string;
            keyContainerUrl: [string, string];
        };
    };
    documentRevisions: {
        key: string;
        value: LocalDocumentRevision;
    };
    computedAttributes: {
        key: [string, string];
        value: {
            model: string;
            url: string;
            [attribute: string]: unknown;
        };
    };
}

export class SoukaiIndexedDB {
    private promisedConnection: PromisedValue<IDBPDatabase<SoukaiIndexedDBSchema>> | null = null;
    private _listeners = new ListenersManager<SoukaiIndexedDBListener>();

    public get listeners(): Listeners<SoukaiIndexedDBListener> {
        return this._listeners;
    }

    public async connect(): Promise<IDBPDatabase<SoukaiIndexedDBSchema>> {
        if (!this.promisedConnection) {
            const promised = (this.promisedConnection = new PromisedValue());

            try {
                const connection = await openDB<SoukaiIndexedDBSchema>(getNamespace(), 2, {
                    upgrade: (database, oldVersion) => this.upgrade(database, oldVersion),
                    blocked: () => this.throwDatabaseBlockedError(),
                    blocking: (_, blockedVersion) => {
                        connection.close();

                        if (this.promisedConnection === promised) {
                            this.promisedConnection = null;
                        }

                        if (blockedVersion === null) {
                            void this._listeners.emit('onCleared');
                        }
                    },
                });

                promised.resolve(connection);
            } catch (error) {
                promised.reject(error instanceof Error ? error : new Error(String(error)));

                if (this.promisedConnection === promised) {
                    this.promisedConnection = null;
                }
            }

            return promised;
        }

        return this.promisedConnection;
    }

    public async close(): Promise<void> {
        if (!this.promisedConnection) {
            return;
        }

        try {
            const connection = await this.promisedConnection;

            connection.close();
        } finally {
            this.promisedConnection = null;
        }
    }

    public async clear(): Promise<void> {
        await this.close();
        await deleteDB(getNamespace(), {
            blocked: () => this.throwDatabaseBlockedError(),
        });

        await this._listeners.emit('onCleared');
    }

    private upgrade(database: IDBPDatabase<SoukaiIndexedDBSchema>, oldVersion: number): void {
        if (oldVersion < 1) {
            const documentsStore = database.createObjectStore('documents', { keyPath: 'url' });
            const filesStore = database.createObjectStore('files', { keyPath: 'url' });
            const localChangesStore = database.createObjectStore('localChanges', {
                keyPath: 'documentUrl',
            });

            database.createObjectStore('containers', { keyPath: 'url' });
            database.createObjectStore('fileContents', { keyPath: 'url' });
            database.createObjectStore('computedAttributes', { keyPath: ['model', 'url'] });

            documentsStore.createIndex('containerUrl', 'containerUrl', { unique: false });
            documentsStore.createIndex('lastModifiedAt', 'lastModifiedAt', { unique: false });
            documentsStore.createIndex('status', 'status', { unique: false });
            filesStore.createIndex('containerUrl', 'containerUrl', { unique: false });
            localChangesStore.createIndex('containerUrl', 'containerUrl', { unique: false });
        }

        if (oldVersion < 2) {
            const snapshotsStore = database.createObjectStore('snapshots', { keyPath: ['key', 'documentUrl'] });

            database.createObjectStore('documentRevisions', { keyPath: 'url' });
            snapshotsStore.createIndex('documentUrl', 'documentUrl', { unique: false });
            snapshotsStore.createIndex('containerUrl', 'containerUrl', { unique: false });
            snapshotsStore.createIndex('keyContainerUrl', ['key', 'containerUrl'], { unique: false });
        }
    }

    private throwDatabaseBlockedError(): void {
        throw new SoukaiError("An attempt to open Soukai's IndexedDB connection has been blocked");
    }
}

export default facade(SoukaiIndexedDB);
