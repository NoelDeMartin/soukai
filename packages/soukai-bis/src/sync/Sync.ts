import {
    ListenersManager,
    arrayEquals,
    arrayFrom,
    arrayUnique,
    coalesce,
    facade,
    fail,
    invade,
    isDevelopment,
    once,
    silenced,
    urlRoute,
} from '@noeldemartin/utils';
import type { ListenerPayload, Listeners } from '@noeldemartin/utils';
import type LocalEngine from 'soukai-bis/engines/LocalEngine';
import { getEngine } from 'soukai-bis/engines/state';
import { isLocalEngine } from 'soukai-bis/engines/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import {
    assertSyncSourceModelsBooted,
    deleteSyncSourceData,
    getSyncSourceUrl,
    isInSyncSource,
} from 'soukai-bis/jobs/sync/sources';
import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type { SyncApplicationModel } from 'soukai-bis/jobs/sync/SyncJob';
import type { SyncJobRunner } from 'soukai-bis/jobs/sync/SyncJobRunner';
import { isSameOrDescendantUrl } from 'soukai-bis/lib/internals/urls';
import { isCoreModel } from 'soukai-bis/models/core';
import { trackLocalChanges, stopTrackingLocalChanges } from 'soukai-bis/models/local-changes';
import { onModelBooted } from 'soukai-bis/models/registry';
import type { ModelConstructor } from 'soukai-bis/models/types';

import { listContainerUrls } from './concerns/container-urls';
import type { ModelContainerUrls } from './concerns/container-urls';
import type { SetupContainerUrls } from './concerns/setup';
import { getSyncApplicationModels, getSyncDeclaration } from './registrations';
import SyncSession, { SyncSetupStatuses, SyncStatuses } from './SyncSession';
import type { SyncListener, SyncSessionConfig, SyncSetupStatus, SyncStatus } from './SyncSession';

export type SyncSetupPhase = 'started' | 'migrated' | 'completed';

export interface SyncPersistedState {
    setupPhase: SyncSetupPhase | null;
    setupPaused: boolean;
    setupContainerUrls: SetupContainerUrls | null;
    containerUrls: Record<string, ModelContainerUrls>;
    sources: SyncSource[];
}

export interface SyncServiceListener extends SyncListener {
    onSessionStarted?(session: SyncSession): unknown;
    onSessionEnded?(session: SyncSession): unknown;
}

export interface SyncStorageProvider {
    getState(): SyncPersistedState | Promise<SyncPersistedState>;
    setState(state: Partial<SyncPersistedState>): unknown;
}

export interface SyncBootConfig {
    storageProvider: SyncStorageProvider;
    models?: SyncApplicationModel[];
    fixMalformedAttributes?: boolean;
    jobRunner?: SyncJobRunner;
}

export class SyncService {
    public readonly refreshLocalChanges = coalesce(() => this.performRefreshLocalChanges());
    private _session: SyncSession | null = null;
    private _listeners = new ListenersManager<SyncServiceListener>();
    private _storageProvider: SyncStorageProvider | null = null;
    private _models: SyncApplicationModel[] = [];
    private _fixMalformedAttributes = false;
    private _setupPhase: SyncSetupPhase | null = null;
    private _setupPaused = false;
    private _setupContainerUrls: SetupContainerUrls | null = null;
    private _jobRunner: SyncJobRunner | null = null;
    private _containerUrls: Record<string, ModelContainerUrls> = {};
    private _sources: SyncSource[] = [];
    private _localContainerUrls = new Map<ModelConstructor, string>();
    private _localChangesCount = 0;
    private _deferredSyncCount = 0;
    private localChangesEngine: LocalEngine | null = null;
    private stopListeningLocalChanges: (() => void) | null = null;
    private stopListeningBootedModels: (() => void) | null = null;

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

    public get jobRunner(): SyncJobRunner | null {
        return this._jobRunner;
    }

    public get status(): SyncStatus {
        return this._session?.status ?? SyncStatuses.Disconnected;
    }

    public get setupPhase(): SyncSetupPhase | null {
        return this._setupPhase;
    }

    public get setupOngoing(): boolean {
        return this._setupPhase === 'started' || this._setupPhase === 'migrated';
    }

    public get localUrlsMigrated(): boolean {
        return this._setupPhase === 'migrated' || this._setupPhase === 'completed';
    }

    public get setupCompleted(): boolean {
        return this._setupPhase === 'completed';
    }

    public get setupPaused(): boolean {
        return this._setupPaused;
    }

    public get setupContainerUrls(): SetupContainerUrls | null {
        return this._setupContainerUrls ? { ...this._setupContainerUrls } : null;
    }

    public get setupRunning(): boolean {
        return this._session?.setupRunning ?? false;
    }

    public get setupError(): unknown {
        return this._session?.setupError ?? null;
    }

    public get setupStatus(): SyncSetupStatus {
        if (!this._setupPhase) {
            return SyncSetupStatuses.Pending;
        }

        if (this.setupCompleted) {
            return SyncSetupStatuses.Completed;
        }

        if (this.status === SyncStatuses.Disconnected) {
            return SyncSetupStatuses.Disconnected;
        }

        const setupBusy = this.setupRunning || this.status === SyncStatuses.Syncing;

        if (this.setupPaused && !setupBusy) {
            return SyncSetupStatuses.Paused;
        }

        if (this.status === SyncStatuses.Offline) {
            return SyncSetupStatuses.Offline;
        }

        if (this.setupError && !setupBusy) {
            return SyncSetupStatuses.Failed;
        }

        return SyncSetupStatuses.Syncing;
    }

    public get containerUrls(): Record<string, ModelContainerUrls> {
        return { ...this._containerUrls };
    }

    public get sources(): SyncSource[] {
        return this._sources.slice(0);
    }

    public get localChangesCount(): number {
        return this._localChangesCount;
    }

    public get syncDeferred(): boolean {
        return this._deferredSyncCount > 0;
    }

    public async boot(config: SyncBootConfig): Promise<void> {
        if (this.session) {
            throw new SoukaiError("Sync can't be booted while a session is running");
        }

        const persistedState = await config.storageProvider.getState();

        persistedState.sources.forEach((source) => assertSyncSourceModelsBooted(source));

        this.cleanup();

        this._storageProvider = config.storageProvider;
        this._models = config.models ? [...config.models] : getSyncApplicationModels();
        this._fixMalformedAttributes = config.fixMalformedAttributes ?? false;
        this._jobRunner = config.jobRunner ?? null;
        this._setupPhase = persistedState.setupPhase;
        this._setupPaused = persistedState.setupPaused;
        this._setupContainerUrls = persistedState.setupContainerUrls ? { ...persistedState.setupContainerUrls } : null;
        this._containerUrls = { ...persistedState.containerUrls };
        this._sources = [...persistedState.sources];

        for (const { model } of this._models) {
            if (!this._localContainerUrls.has(model)) {
                this._localContainerUrls.set(model, model.defaultContainerUrl);
            }
        }

        if (!config.models && isDevelopment()) {
            this.stopListeningBootedModels = this.warnAboutModelsBootedLate();
        }

        if (this.localUrlsMigrated) {
            for (const { model } of this.getRegisteredModels()) {
                const modelContainerUrls = this._containerUrls[model.modelName];

                modelContainerUrls && (model.defaultContainerUrl = modelContainerUrls.default);
            }

            this.trackLocalChanges(this._models.map(({ model }) => model));
        }

        this.bindLocalChangesListener();

        if (this.localChangesEngine) {
            await this.refreshLocalChanges();
        } else {
            this._localChangesCount = 0;
        }
    }

    public getDiscoveryUrls(modelClass: ModelConstructor): string[] {
        const containerUrls = this._containerUrls[modelClass.modelName];
        const sourceUrls = this._sources
            .filter((source) => source.models.includes(modelClass))
            .map((source) => source.containerUrl ?? source.instanceUrl);

        return arrayUnique([
            ...(containerUrls ? listContainerUrls(containerUrls) : [modelClass.defaultContainerUrl]),
            ...sourceUrls,
        ]);
    }

    public trackLocalChanges(models: ModelConstructor | ModelConstructor[]): void {
        arrayFrom(models).forEach((model) => trackLocalChanges(model));
    }

    public async pauseSetup(): Promise<void> {
        this.assertBooted();

        if (!this.setupOngoing) {
            return;
        }

        this._setupPaused = true;

        await this.storageProvider.setState({ setupPaused: true });
        await this.emit('onUpdated', { setupPaused: true });

        if (this._session) {
            this._session.cancelScheduledPush();
            await this._session.activeJob?.cancel();
        }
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
        this.bindLocalChangesListener();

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

        if (config.resumeSetupOnConnect ?? true) {
            void silenced(session.resumeSetup());
        }

        return session;
    }

    public deferSync(): void {
        this._deferredSyncCount++;
        this._session?.cancelScheduledPush();
    }

    public async resumeSync(): Promise<void> {
        if (this._deferredSyncCount === 0) {
            return;
        }

        this._deferredSyncCount--;

        if (this._deferredSyncCount !== 0) {
            return;
        }

        await this.refreshLocalChanges();

        const session = this._session;

        if (session && !this.syncDeferred && invade(session, ['consumePendingPollSync']).consumePendingPollSync()) {
            session.cancelScheduledPush();
            void session.synchronize();
        }
    }

    public async withDeferredSync<T>(operation: () => Promise<T> | T): Promise<T> {
        this.deferSync();

        let result: T;

        try {
            result = await operation();
        } catch (error) {
            await silenced(this.resumeSync());

            throw error;
        }

        await this.resumeSync();

        return result;
    }

    protected getRegisteredModels(): SyncApplicationModel[] {
        return this._models.filter((syncModel) => !!syncModel.registration);
    }

    protected async startSetup(containerUrls?: SetupContainerUrls): Promise<void> {
        const changes: Partial<SyncPersistedState> = {};

        if (this._setupPaused) {
            this._setupPaused = false;
            changes.setupPaused = false;
        }

        if (this._setupPhase === null) {
            this._setupPhase = 'started';
            changes.setupPhase = 'started';
        }

        if (containerUrls !== undefined) {
            this._setupContainerUrls = { ...containerUrls };
            changes.setupContainerUrls = this.setupContainerUrls;
        }

        if (Object.keys(changes).length === 0) {
            return;
        }

        await this.storageProvider.setState(changes);
        await this.emit('onUpdated', changes);
    }

    protected async completeMigration(): Promise<void> {
        if (this.localUrlsMigrated) {
            return;
        }

        this.trackLocalChanges(this._models.map(({ model }) => model));

        await this.updateSetupPhase('migrated');
    }

    protected async completeSetup(): Promise<void> {
        if (!this.localUrlsMigrated || this.setupCompleted) {
            return;
        }

        this._setupPhase = 'completed';
        this._setupPaused = false;
        this._setupContainerUrls = null;

        const changes: Partial<SyncPersistedState> = {
            setupPhase: 'completed',
            setupPaused: false,
            setupContainerUrls: null,
        };

        await this.storageProvider.setState(changes);
        await this.emit('onUpdated', changes);
    }

    protected async updateSetupPhase(setupPhase: SyncSetupPhase): Promise<void> {
        this._setupPhase = setupPhase;

        await this.storageProvider.setState({ setupPhase });
        await this.emit('onUpdated', { setupPhase });
    }

    protected async resetState(): Promise<void> {
        const previousContainerUrls = this._containerUrls;
        const previousSourceModels = this._sources.flatMap((source) => source.models);

        this._setupPhase = null;
        this._setupPaused = false;
        this._setupContainerUrls = null;
        this._containerUrls = {};
        this._sources = [];

        for (const [model, localContainerUrl] of this._localContainerUrls) {
            model.defaultContainerUrl = localContainerUrl;
        }

        this._models.forEach(({ model }) => stopTrackingLocalChanges(model));

        const resetPersistedState: SyncPersistedState = {
            setupPhase: null,
            setupPaused: false,
            setupContainerUrls: null,
            containerUrls: {},
            sources: [],
        };

        await this.storageProvider.setState(resetPersistedState);
        await this.emit('onUpdated', resetPersistedState);

        const updatedModels = new Set([
            ...this.getRegisteredModels()
                .map(({ model }) => model)
                .filter((model) => previousContainerUrls[model.modelName]),
            ...previousSourceModels,
        ]);

        for (const model of updatedModels) {
            await this.emit('onContainersUpdated', model, this.getDiscoveryUrls(model));
        }
    }

    protected async updateContainerUrls(containerUrls: Record<string, ModelContainerUrls>): Promise<void> {
        const previousContainerUrls = this._containerUrls;

        this._containerUrls = { ...this._containerUrls, ...containerUrls };

        await this.storageProvider.setState({ containerUrls: this.containerUrls });

        for (const { model } of this.getRegisteredModels()) {
            const modelContainerUrls = containerUrls[model.modelName];

            if (!modelContainerUrls) {
                continue;
            }

            const previousModelContainerUrls = previousContainerUrls[model.modelName];
            model.defaultContainerUrl = modelContainerUrls.default;

            if (
                previousModelContainerUrls &&
                arrayEquals(listContainerUrls(previousModelContainerUrls), listContainerUrls(modelContainerUrls))
            ) {
                continue;
            }

            await this.emit('onContainersUpdated', model, this.getDiscoveryUrls(model));
        }

        await this.emit('onUpdated', { containerUrls: this.containerUrls });
    }

    protected async updateSources(sources: SyncSource[]): Promise<void> {
        const changedModels = new Set(
            [...this._sources, ...sources]
                .filter((source) => !this._sources.includes(source) || !sources.includes(source))
                .flatMap((source) => source.models),
        );

        this._sources = sources;

        await this.storageProvider.setState({ sources: this.sources });
        await this.emit('onUpdated', { sources: this.sources });

        for (const model of changedModels) {
            await this.emit('onContainersUpdated', model, this.getDiscoveryUrls(model));
        }
    }

    private bindLocalChangesListener(): void {
        const engine = getEngine();
        const localEngine = engine && isLocalEngine(engine) ? engine : null;

        if (localEngine === this.localChangesEngine) {
            return;
        }

        this.stopListeningLocalChanges?.();
        this.stopListeningLocalChanges = null;
        this.localChangesEngine = localEngine;

        if (localEngine) {
            this.stopListeningLocalChanges = localEngine.listeners.add({
                onLocalChangesUpdated: () => this.refreshLocalChangesUnlessDeferred(),
            });
        }
    }

    private warnAboutModelsBootedLate(): () => void {
        return onModelBooted((modelClass) => {
            if (
                isCoreModel(modelClass) ||
                modelClass.remote ||
                getSyncDeclaration(modelClass) === false ||
                this._models.some(({ model }) => model === modelClass)
            ) {
                return;
            }

            // oxlint-disable-next-line no-console
            console.warn(
                `Model '${modelClass.modelName}' was booted after Sync.boot() and won't be synced. ` +
                    'Boot all synced models before calling Sync.boot().',
            );
        });
    }

    private async refreshLocalChangesUnlessDeferred(): Promise<void> {
        if (this.syncDeferred) {
            return;
        }

        await this.refreshLocalChanges();
    }

    private async performRefreshLocalChanges(): Promise<void> {
        this.bindLocalChangesListener();

        if (!this.localChangesEngine) {
            return;
        }

        const changesets = await this.localChangesEngine.getLocalChangesets();
        const previousCount = this._localChangesCount;

        this._localChangesCount = changesets.length;

        if (this._localChangesCount !== previousCount) {
            await this.emit('onUpdated', { localChangesCount: this._localChangesCount });
        }

        if (this._session) {
            invade(this._session, ['onLocalChangesUpdated']).onLocalChangesUpdated(changesets);
        }
    }

    private async discardSource(source: SyncSource): Promise<void> {
        const sourceUrl = getSyncSourceUrl(source);

        await this.updateSources(this._sources.filter((syncSource) => getSyncSourceUrl(syncSource) !== sourceUrl));

        if (this.overlapsSyncedData(source)) {
            return;
        }

        const deletedUrls = await deleteSyncSourceData(source);

        for (const url of deletedUrls) {
            await this.emit('onDocumentDeleted', url);
        }

        await this.refreshLocalChanges();
    }

    private overlapsSyncedData(source: SyncSource): boolean {
        const sourceUrl = getSyncSourceUrl(source);
        const containerUrls = Object.values(this._containerUrls).flatMap(listContainerUrls);
        const syncedUrls = [
            ...this._sources.map((syncSource) => getSyncSourceUrl(syncSource)),
            ...containerUrls.map((url) => urlRoute(url)),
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

    private cleanup(): void {
        this.stopListeningLocalChanges?.();
        this.stopListeningLocalChanges = null;
        this.localChangesEngine = null;
        this.stopListeningBootedModels?.();
        this.stopListeningBootedModels = null;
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
