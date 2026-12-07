import type { ExternalSource } from 'soukai-bis/jobs/sync/external-sources';
import type { SyncSetupState, SyncStorageProvider } from 'soukai-bis/sync/Sync';
import type { ModelContainerUrls } from 'soukai-bis/sync/SyncSession';

export default class FakeSyncStorageProvider implements SyncStorageProvider {
    public setupState: SyncSetupState | null;
    public containerUrls: Record<string, ModelContainerUrls>;
    public externalSources: ExternalSource[];

    constructor(
        options: {
            setupState?: SyncSetupState | null;
            containerUrls?: Record<string, ModelContainerUrls>;
            externalSources?: ExternalSource[];
        } = {},
    ) {
        this.setupState = options.setupState ?? null;
        this.containerUrls = options.containerUrls ?? {};
        this.externalSources = options.externalSources ?? [];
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

    public getExternalSources(): ExternalSource[] {
        return this.externalSources;
    }

    public setExternalSources(externalSources: ExternalSource[]): void {
        this.externalSources = externalSources;
    }
}
