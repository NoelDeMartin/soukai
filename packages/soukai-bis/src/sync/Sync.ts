import {
    ListenersManager,
    arrayEquals,
    arrayFrom,
    facade,
    fail,
    invade,
    once,
    silenced,
    urlRoute,
} from '@noeldemartin/utils';
import type { ListenerPayload, Listeners } from '@noeldemartin/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import {
    assertSyncSourceModelsBooted,
    deleteSyncSourceData,
    getSyncSourceUrl,
    isInSyncSource,
} from 'soukai-bis/jobs/sync/sources';
import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncApplicationModel } from 'soukai-bis/jobs/sync/SyncJob';
import { isSameOrDescendantUrl } from 'soukai-bis/lib/internals/urls';
import { trackLocalChanges, stopTrackingLocalChanges } from 'soukai-bis/models/local-changes';
import type { ModelConstructor } from 'soukai-bis/models/types';

import { getDiscoveryUrls } from './concerns/container-urls';
import type { ModelContainerUrls } from './concerns/container-urls';
import SyncSession from './SyncSession';
import type { SyncListener, SyncSessionConfig } from './SyncSession';

export type SyncSetupState = 'migrated' | 'completed';

export interface SyncServiceListener extends SyncListener {
    onSessionStarted?(session: SyncSession): unknown;
    onSessionEnded?(session: SyncSession): unknown;
}

export interface SyncStorageProvider {
    getSetupState(): SyncSetupState | null | Promise<SyncSetupState | null>;
    setSetupState(setupState: SyncSetupState | null): unknown;
    getContainerUrls(): Record<string, ModelContainerUrls> | Promise<Record<string, ModelContainerUrls>>;
    setContainerUrls(containerUrls: Record<string, ModelContainerUrls>): unknown;
    getSources(): SyncSource[] | Promise<SyncSource[]>;
    setSources(sources: SyncSource[]): unknown;
}

export interface SyncBootConfig {
    storageProvider: SyncStorageProvider;
    models?: SyncApplicationModel[];
    fixMalformedAttributes?: boolean;
}

export class SyncService {
    private _session: SyncSession | null = null;
    private _listeners = new ListenersManager<SyncServiceListener>();
    private _storageProvider: SyncStorageProvider | null = null;
    private _models: SyncApplicationModel[] = [];
    private _fixMalformedAttributes = false;
    private _setupState: SyncSetupState | null = null;
    private _containerUrls: Record<string, ModelContainerUrls> = {};
    private _sources: SyncSource[] = [];
    private _localContainerUrls = new Map<ModelConstructor, string>();
    private _deferredAutoPushCount = 0;

    public get session(): SyncSession | null {
        return this._session;
    }

    public get listeners(): Listeners<SyncServiceListener> {
        return this._listeners;
    }

    public get booted(): boolean {
        return !!this._storageProvider;
    }

    public get models(): SyncApplicationModel[] {
        return this._models.slice(0);
    }

    public get fixMalformedAttributes(): boolean {
        return this._fixMalformedAttributes;
    }

    public get setupState(): SyncSetupState | null {
        return this._setupState;
    }

    public get localUrlsMigrated(): boolean {
        return this._setupState !== null;
    }

    public get setupCompleted(): boolean {
        return this._setupState === 'completed';
    }

    public get containerUrls(): Record<string, ModelContainerUrls> {
        return { ...this._containerUrls };
    }

    public get sources(): SyncSource[] {
        return this._sources.slice(0);
    }

    public get autoPushDeferred(): boolean {
        return this._deferredAutoPushCount > 0;
    }

    public async boot(config: SyncBootConfig): Promise<void> {
        if (this.session) {
            throw new SoukaiError("Sync can't be booted while a session is running");
        }

        const setupState = await config.storageProvider.getSetupState();
        const containerUrls = await config.storageProvider.getContainerUrls();
        const sources = await config.storageProvider.getSources();

        sources.forEach((source) => assertSyncSourceModelsBooted(source));

        this._storageProvider = config.storageProvider;
        this._models = [...(config.models ?? [])];
        this._fixMalformedAttributes = config.fixMalformedAttributes ?? false;
        this._setupState = setupState;
        this._containerUrls = { ...containerUrls };
        this._sources = [...sources];

        for (const { model } of this._models) {
            if (!this._localContainerUrls.has(model)) {
                this._localContainerUrls.set(model, model.defaultContainerUrl);
            }
        }

        if (!this.localUrlsMigrated) {
            return;
        }

        for (const { model } of this.getRegisteredModels()) {
            const modelContainerUrls = containerUrls[model.modelName];

            modelContainerUrls && (model.defaultContainerUrl = modelContainerUrls.default);
        }

        this.trackLocalChanges(this._models.map(({ model }) => model));
    }

    public getDiscoveryUrls(modelClass: ModelConstructor): string[] {
        const containerUrls = this._containerUrls[modelClass.modelName];

        return containerUrls ? getDiscoveryUrls(containerUrls) : [modelClass.defaultContainerUrl];
    }

    public trackLocalChanges(models: ModelConstructor | ModelConstructor[]): void {
        arrayFrom(models).forEach((model) => trackLocalChanges(model));
    }

    public async addSource(source: SyncSource): Promise<void> {
        this.assertBooted();

        if (this.hasSource(source)) {
            return;
        }

        assertSyncSourceModelsBooted(source);

        await this.updateSources([...this._sources, source]);
    }

    public hasSource(source: SyncSource): boolean {
        const sourceUrl = getSyncSourceUrl(source);

        return this._sources.some((syncSource) => getSyncSourceUrl(syncSource) === sourceUrl);
    }

    public isInSource(url: string): boolean {
        return this._sources.some((source) => isInSyncSource(source, url));
    }

    public async removeSource(source: SyncSource): Promise<void> {
        if (!this.hasSource(source)) {
            return;
        }

        this.assertBooted();

        const session = this._session;

        if (session) {
            await invade(session, ['lock']).lock(() => this.discardSource(source));

            return;
        }

        await this.discardSource(source);
    }

    public async connect(config: SyncSessionConfig): Promise<SyncSession> {
        if (this.session) {
            throw new SoukaiError(
                "Sync already has a running session, call its disconnect() method and wait until it's done first",
            );
        }

        this.assertBooted();

        const session = new SyncSession(config, this, this._listeners);
        const endSession = once(async () => {
            this._session === session && (this._session = null);

            await this._listeners.emit('onSessionEnded', session);
        });

        this._session = session;

        try {
            await this._listeners.emit('onSessionStarted', session);
            await invade(session, ['connect']).connect(endSession);
        } catch (error) {
            await session.disconnect();
            await endSession();

            throw error;
        }

        return session;
    }

    public deferAutoPush(): void {
        this._deferredAutoPushCount++;
        this._session?.cancelScheduledPush();
    }

    public async resumeAutoPush(): Promise<void> {
        if (this._deferredAutoPushCount === 0) {
            return;
        }

        this._deferredAutoPushCount--;

        if (this._deferredAutoPushCount === 0) {
            await this._session?.refreshLocalChanges();
        }
    }

    public async withDeferredAutoPush<T>(operation: () => Promise<T> | T): Promise<T> {
        this.deferAutoPush();

        let result: T;

        try {
            result = await operation();
        } catch (error) {
            await silenced(this.resumeAutoPush());

            throw error;
        }

        await this.resumeAutoPush();

        return result;
    }

    protected getRegisteredModels(): SyncApplicationModel[] {
        return this._models.filter((syncModel) => !!syncModel.registration);
    }

    protected async completeMigration(): Promise<void> {
        if (this.localUrlsMigrated) {
            return;
        }

        this.trackLocalChanges(this._models.map(({ model }) => model));

        await this.updateSetupState('migrated');
    }

    protected async completeSetup(): Promise<void> {
        if (!this.localUrlsMigrated || this.setupCompleted) {
            return;
        }

        await this.updateSetupState('completed');
    }

    protected async updateSetupState(setupState: SyncSetupState): Promise<void> {
        this._setupState = setupState;

        await this.storageProvider.setSetupState(setupState);
        await this.emit('onUpdated', { setupState });
    }

    protected async resetState(): Promise<void> {
        const previousContainerUrls = this._containerUrls;

        this._setupState = null;
        this._containerUrls = {};
        this._sources = [];

        for (const [model, localContainerUrl] of this._localContainerUrls) {
            model.defaultContainerUrl = localContainerUrl;
        }

        this._models.forEach(({ model }) => stopTrackingLocalChanges(model));

        await this.storageProvider.setSetupState(null);
        await this.storageProvider.setContainerUrls({});
        await this.storageProvider.setSources([]);
        await this.emit('onUpdated', { setupState: null, containerUrls: {}, sources: [] });

        for (const { model } of this.getRegisteredModels()) {
            if (!previousContainerUrls[model.modelName]) {
                continue;
            }

            await this.emit('onContainersUpdated', model, this.getDiscoveryUrls(model));
        }
    }

    protected async updateContainerUrls(containerUrls: Record<string, ModelContainerUrls>): Promise<void> {
        const previousContainerUrls = this._containerUrls;

        this._containerUrls = { ...this._containerUrls, ...containerUrls };

        await this.storageProvider.setContainerUrls(this._containerUrls);

        for (const { model } of this.getRegisteredModels()) {
            const modelContainerUrls = containerUrls[model.modelName];

            if (!modelContainerUrls) {
                continue;
            }

            const previousModelContainerUrls = previousContainerUrls[model.modelName];
            const discoveryUrls = getDiscoveryUrls(modelContainerUrls);

            model.defaultContainerUrl = modelContainerUrls.default;

            if (
                previousModelContainerUrls &&
                arrayEquals(getDiscoveryUrls(previousModelContainerUrls), discoveryUrls)
            ) {
                continue;
            }

            await this.emit('onContainersUpdated', model, discoveryUrls);
        }

        await this.emit('onUpdated', { containerUrls: this._containerUrls });
    }

    protected async updateSources(sources: SyncSource[]): Promise<void> {
        this._sources = sources;

        await this.storageProvider.setSources(this.sources);
        await this.emit('onUpdated', { sources: this.sources });
    }

    private async discardSource(source: SyncSource): Promise<void> {
        const sourceUrl = getSyncSourceUrl(source);

        await this.updateSources(this._sources.filter((syncSource) => getSyncSourceUrl(syncSource) !== sourceUrl));

        if (this.overlapsSyncedData(source)) {
            return;
        }

        await deleteSyncSourceData(source);
        await this.session?.refreshLocalChanges();
    }

    private overlapsSyncedData(source: SyncSource): boolean {
        const sourceUrl = getSyncSourceUrl(source);
        const discoveryUrls = Object.values(this._containerUrls).flatMap(getDiscoveryUrls);
        const syncedUrls = [
            ...this._sources.map((syncSource) => getSyncSourceUrl(syncSource)),
            ...discoveryUrls.map((url) => urlRoute(url)),
        ];

        return syncedUrls.some(
            (syncedUrl) => isSameOrDescendantUrl(syncedUrl, sourceUrl) || isSameOrDescendantUrl(sourceUrl, syncedUrl),
        );
    }

    private assertBooted(): void {
        if (this.booted) {
            return;
        }

        throw new SoukaiError("Sync hasn't been booted, call boot() first");
    }

    private get storageProvider(): SyncStorageProvider {
        return this._storageProvider ?? fail(SoukaiError, "Sync hasn't been booted, call boot() first");
    }

    private async emit<TEvent extends keyof SyncListener>(
        event: TEvent,
        ...payload: ListenerPayload<SyncListener, TEvent>
    ): Promise<void> {
        if (this._session) {
            await invade(this._session, ['emit']).emit(event, ...payload);

            return;
        }

        await this._listeners.emit(event, ...(payload as ListenerPayload<SyncServiceListener, TEvent>));
    }
}

export default facade(SyncService);
