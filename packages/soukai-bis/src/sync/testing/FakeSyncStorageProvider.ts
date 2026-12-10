import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncSetupState, SyncStorageProvider } from 'soukai-bis/sync/Sync';
import type { ModelContainerUrls } from 'soukai-bis/sync/SyncSession';

export default class FakeSyncStorageProvider implements SyncStorageProvider {
    public setupState: SyncSetupState | null;
    public containerUrls: Record<string, ModelContainerUrls>;
    public sources: SyncSource[];

    constructor(
        options: {
            setupState?: SyncSetupState | null;
            containerUrls?: Record<string, ModelContainerUrls>;
            sources?: SyncSource[];
        } = {},
    ) {
        this.setupState = options.setupState ?? null;
        this.containerUrls = options.containerUrls ?? {};
        this.sources = options.sources ?? [];
    }

    public getSetupState(): SyncSetupState | null {
        return this.setupState;
    }

    public setSetupState(setupState: SyncSetupState | null): void {
        this.setupState = setupState;
    }

    public getContainerUrls(): Record<string, ModelContainerUrls> {
        return this.containerUrls;
    }

    public setContainerUrls(containerUrls: Record<string, ModelContainerUrls>): void {
        this.containerUrls = containerUrls;
    }

    public getSources(): SyncSource[] {
        return this.sources;
    }

    public setSources(sources: SyncSource[]): void {
        this.sources = sources;
    }
}
