import { Storage, arrayFilter, isPlainObject } from '@noeldemartin/utils';
import { restoreSyncSource, serializeSyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncSource, SerializedSyncSource } from 'soukai-bis/jobs/sync/sources';
import { getNamespace } from 'soukai-bis/lib/namespace';
import type { ModelContainerUrls } from 'soukai-bis/sync/concerns/container-urls';
import type { SetupContainerUrls } from 'soukai-bis/sync/concerns/setup';
import type { SyncPersistedState, SyncSetupPhase, SyncStorageProvider } from 'soukai-bis/sync/Sync';

type SyncStateKey = keyof SyncPersistedState;

export interface LocalStorageSyncStorageProviderOptions {
    namespace?: string;
}

export default class LocalStorageSyncStorageProvider implements SyncStorageProvider {
    public readonly namespace: string;

    constructor(options: LocalStorageSyncStorageProviderOptions = {}) {
        this.namespace = options.namespace ?? `${getNamespace()}-sync`;
    }

    public getState(): SyncPersistedState {
        return {
            setupPhase: this.getSetupPhase(),
            setupPaused: this.getSetupPaused(),
            setupContainerUrls: this.getSetupContainerUrls(),
            containerUrls: this.getContainerUrls(),
            sources: this.getSources(),
        };
    }

    public setState(state: Partial<SyncPersistedState>): void {
        if (state.setupPhase !== undefined) {
            this.set('setupPhase', state.setupPhase);
        }

        if (state.setupPaused !== undefined) {
            this.set('setupPaused', state.setupPaused);
        }

        if (state.setupContainerUrls !== undefined) {
            this.set('setupContainerUrls', state.setupContainerUrls);
        }

        if (state.containerUrls !== undefined) {
            this.set('containerUrls', state.containerUrls);
        }

        if (state.sources !== undefined) {
            this.set('sources', state.sources.map(serializeSyncSource));
        }
    }

    private getSetupPhase(): SyncSetupPhase | null {
        const setupPhase = this.get<unknown>('setupPhase', null);

        return setupPhase === 'started' || setupPhase === 'migrated' || setupPhase === 'completed' ? setupPhase : null;
    }

    private getSetupPaused(): boolean {
        const setupPaused = this.get<unknown>('setupPaused', false);

        return typeof setupPaused === 'boolean' ? setupPaused : false;
    }

    private getSetupContainerUrls(): SetupContainerUrls | null {
        const setupContainerUrls = this.get<unknown>('setupContainerUrls', null);

        return isPlainObject(setupContainerUrls) ? (setupContainerUrls as SetupContainerUrls) : null;
    }

    private getContainerUrls(): Record<string, ModelContainerUrls> {
        const containerUrls = this.get<Record<string, ModelContainerUrls>>('containerUrls', {});

        return isPlainObject(containerUrls) ? containerUrls : {};
    }

    private getSources(): SyncSource[] {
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
