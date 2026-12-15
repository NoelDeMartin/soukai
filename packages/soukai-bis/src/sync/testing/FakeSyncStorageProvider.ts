import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncPersistedState, SyncSetupPhase, SyncStorageProvider } from 'soukai-bis/sync/Sync';
import type { ModelContainerUrls, SetupContainerUrls } from 'soukai-bis/sync/SyncSession';

export default class FakeSyncStorageProvider implements SyncStorageProvider {
    public setupPhase: SyncSetupPhase | null;
    public setupPaused: boolean;
    public setupContainerUrls: SetupContainerUrls | null;
    public containerUrls: Record<string, ModelContainerUrls>;
    public sources: SyncSource[];

    constructor(options: Partial<SyncPersistedState> = {}) {
        this.setupPhase = options.setupPhase ?? null;
        this.setupPaused = options.setupPaused ?? false;
        this.setupContainerUrls = options.setupContainerUrls ?? null;
        this.containerUrls = options.containerUrls ?? {};
        this.sources = options.sources ?? [];
    }

    public getState(): SyncPersistedState {
        return {
            setupPhase: this.setupPhase,
            setupPaused: this.setupPaused,
            setupContainerUrls: this.setupContainerUrls,
            containerUrls: this.containerUrls,
            sources: this.sources,
        };
    }

    public setState(state: Partial<SyncPersistedState>): void {
        if (state.setupPhase !== undefined) {
            this.setupPhase = state.setupPhase;
        }

        if (state.setupPaused !== undefined) {
            this.setupPaused = state.setupPaused;
        }

        if (state.setupContainerUrls !== undefined) {
            this.setupContainerUrls = state.setupContainerUrls;
        }

        if (state.containerUrls !== undefined) {
            this.containerUrls = state.containerUrls;
        }

        if (state.sources !== undefined) {
            this.sources = state.sources;
        }
    }
}
