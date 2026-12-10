import { Storage, arrayFilter, isPlainObject } from '@noeldemartin/utils';
import { restoreSyncSource, serializeSyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncSource, SerializedSyncSource } from 'soukai-bis/jobs/sync/sources';
import { getNamespace } from 'soukai-bis/lib/namespace';
import type { ModelContainerUrls } from 'soukai-bis/sync/concerns/container-urls';
import type { SyncSetupState, SyncStorageProvider } from 'soukai-bis/sync/Sync';

type SyncStateKey = 'setupState' | 'containerUrls' | 'sources';

export interface LocalStorageSyncStorageProviderOptions {
    namespace?: string;
}

export default class LocalStorageSyncStorageProvider implements SyncStorageProvider {
    public readonly namespace: string;

    constructor(options: LocalStorageSyncStorageProviderOptions = {}) {
        this.namespace = options.namespace ?? `${getNamespace()}-sync`;
    }

    public getSetupState(): SyncSetupState | null {
        const setupState = this.get<unknown>('setupState', null);

        return setupState === 'migrated' || setupState === 'completed' ? setupState : null;
    }

    public setSetupState(setupState: SyncSetupState | null): void {
        this.set('setupState', setupState);
    }

    public getContainerUrls(): Record<string, ModelContainerUrls> {
        const containerUrls = this.get<Record<string, ModelContainerUrls>>('containerUrls', {});

        return isPlainObject(containerUrls) ? containerUrls : {};
    }

    public setContainerUrls(containerUrls: Record<string, ModelContainerUrls>): void {
        this.set('containerUrls', containerUrls);
    }

    public getSources(): SyncSource[] {
        const sources = this.get<SerializedSyncSource[]>('sources', []);

        if (!Array.isArray(sources)) {
            return [];
        }

        return arrayFilter(
            sources.map((source) => {
                try {
                    return restoreSyncSource(source);
                } catch (error) {
                    // oxlint-disable-next-line no-console
                    console.warn(`Ignoring source ${source?.containerUrl ?? source?.instanceUrl}`, error);

                    return null;
                }
            }),
        );
    }

    public setSources(sources: SyncSource[]): void {
        this.set('sources', sources.map(serializeSyncSource));
    }

    private get<T>(key: SyncStateKey, defaultValue: T): T {
        try {
            return Storage.get(this.getStorageKey(key), defaultValue);
        } catch {
            return defaultValue;
        }
    }

    private set(key: SyncStateKey, value: unknown): void {
        Storage.set(this.getStorageKey(key), value);
    }

    private getStorageKey(key: SyncStateKey): string {
        return `${this.namespace}:${key}`;
    }
}
