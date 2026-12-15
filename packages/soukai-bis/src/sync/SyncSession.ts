import type { CompleteSolidUserProfile } from '@noeldemartin/solid-utils';
import { Semaphore, debounce, fail, invade, isDevelopment, silenced } from '@noeldemartin/utils';
import type { DebouncedFunction, ListenerPayload, ListenersManager } from '@noeldemartin/utils';
import type { LocalChangeset } from 'soukai-bis/engines/LocalEngine';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import type SyncFailuresError from 'soukai-bis/errors/SyncFailuresError';
import type { SyncSource } from 'soukai-bis/jobs/sync/sources';
import type SyncJob from 'soukai-bis/jobs/sync/SyncJob';
import type {
    DocumentFailedEvent,
    FileFailedEvent,
    FilePushedEvent,
    ModelsRegisteredEvent,
    ModelsRegistrationFailedEvent,
    SyncApplicationModel,
    SyncConflict,
    SyncConflictResolution,
} from 'soukai-bis/jobs/sync/SyncJob';
import type TypeIndex from 'soukai-bis/models/interop/TypeIndex';
import type { ModelConstructor } from 'soukai-bis/models/types';

import {
    getDefaultRemoteContainerUrl,
    initializeContainerUrls,
    trackUnlistedContainerUrls,
} from './concerns/container-urls';
import type { ModelContainerUrls } from './concerns/container-urls';
import { emptySyncFailures } from './concerns/failures';
import type { SyncFailures } from './concerns/failures';
import { shouldPushLocalChanges } from './concerns/local-changes';
import {
    autoCompleteMigration,
    getDefaultSetupContainerUrls,
    normalizeSetupContainerUrls,
    runSetupMigration,
} from './concerns/setup';
import type { SetupContainerUrls, SetupOptions } from './concerns/setup';
import { runSync } from './concerns/sync';
import type { SyncTypeIndexes } from './concerns/sync';
import BrowserNetworkConnectionManager from './network-connection-managers/BrowserNetworkConnectionManager';
import type { NetworkConnectionManager } from './network-connection-managers/NetworkConnectionManager';
import type { SyncService, SyncSetupPhase } from './Sync';
import SyncProfileManager from './SyncProfileManager';

export type { ModelContainerUrls } from './concerns/container-urls';
export type { SetupContainerUrls, SetupOptions } from './concerns/setup';
export type { SyncFailures } from './concerns/failures';
export type { SyncTypeIndexes } from './concerns/sync';

export const SyncStatuses = {
    Disconnected: 'disconnected',
    Offline: 'offline',
    Online: 'online',
    Syncing: 'syncing',
} as const;

export type SyncStatus = (typeof SyncStatuses)[keyof typeof SyncStatuses];

export const SyncSetupStatuses = {
    Pending: 'pending',
    Completed: 'completed',
    Disconnected: SyncStatuses.Disconnected,
    Offline: SyncStatuses.Offline,
    Syncing: SyncStatuses.Syncing,
    Paused: 'paused',
    Failed: 'failed',
} as const;

export type SyncSetupStatus = (typeof SyncSetupStatuses)[keyof typeof SyncSetupStatuses];

export interface SyncState extends SyncFailures {
    connected: boolean;
    online: boolean;
    syncing: boolean;
    status: SyncStatus;
    localChangesCount: number;
    error: unknown;
    setupPhase: SyncSetupPhase | null;
    setupPaused: boolean;
    setupContainerUrls: SetupContainerUrls | null;
    setupRunning: boolean;
    setupError: unknown;
    containerUrls: Record<string, ModelContainerUrls>;
    sources: SyncSource[];
    activeJob: SyncJob | null;
}

export interface SyncCompletedEvent {
    cancelled: boolean;
    error: unknown;
    registrationError: unknown;
    failures: SyncFailuresError | null;
}

export interface SyncListener {
    onUpdated?(changes: Partial<SyncState>): unknown;
    onContainersUpdated?(modelClass: ModelConstructor, discoveryUrls: string[]): unknown;
    onFileUpdated?(url: string): unknown;
    onDocumentUpdated?(url: string): unknown;
    onDocumentDeleted?(url: string): unknown;
    onSyncStarted?(): unknown;
    onSyncCompleted?(event: SyncCompletedEvent): unknown;
    onSyncFailed?(error: unknown): unknown;
    onModelsRegistered?(event: ModelsRegisteredEvent): unknown;
    onModelsRegistrationFailed?(event: ModelsRegistrationFailedEvent): unknown;
    onDocumentFailed?(event: DocumentFailedEvent): unknown;
    onFileFailed?(event: FileFailedEvent): unknown;
    onFilePushed?(event: FilePushedEvent): unknown;
}

export interface UserProfileManager {
    getProfile(): CompleteSolidUserProfile;
    findTypeIndexes?(): Promise<SyncTypeIndexes>;
    createPublicTypeIndex?(): Promise<TypeIndex>;
    createPrivateTypeIndex?(): Promise<TypeIndex>;
    onProfileUpdated?(profile: CompleteSolidUserProfile): unknown;
}

export interface SyncDisconnectOptions {
    reset?: boolean;
}

export interface SyncSessionBaseConfig extends SyncListener {
    networkConnectionManager?: NetworkConnectionManager;
    autoPush?: boolean;
    autoPushDelay?: number;
    pollingInterval?: number | null;
    resumeSetupOnConnect?: boolean;
    maxErrors?: number;
    maxExternalErrors?: number;
    resolveConflict?(conflict: SyncConflict): Promise<SyncConflictResolution>;
}

export type SyncSessionConfig = SyncSessionBaseConfig &
    ({ user: CompleteSolidUserProfile; profileManager?: never } | { profileManager: UserProfileManager; user?: never });

export default class SyncSession {
    protected config: SyncSessionConfig;
    protected profileManager: UserProfileManager;
    protected networkConnectionManager: NetworkConnectionManager;
    protected service: SyncService;
    protected autoPush: boolean;
    protected previousSyncPendingChangesets: LocalChangeset[] = [];
    protected listeners: ListenersManager<SyncListener> | null;
    private _connected = false;
    private _disconnecting = false;
    private _online: boolean;
    private _syncing = false;
    private _error: unknown = null;
    private _failures: SyncFailures = emptySyncFailures();
    private _activeJob: SyncJob | null = null;
    private _setupRunning = false;
    private _setupError: unknown = null;
    private asyncLock = new Semaphore();
    private disconnection: Promise<void> | null = null;
    private setupPromise: Promise<void> | null = null;
    private resetOnDisconnect = false;
    private onDisconnected: (() => unknown) | null = null;
    private unsubscribers: (() => void)[] = [];
    private pushLocalChanges: DebouncedFunction<[]>;
    private pollingIntervalMs: number | null;
    private pollingTimer: ReturnType<typeof setInterval> | null = null;
    private _pendingPollSync = false;

    constructor(
        config: SyncSessionConfig,
        service: SyncService,
        listeners: ListenersManager<SyncListener> | null = null,
    ) {
        this.config = config;
        this.profileManager = config.profileManager ?? new SyncProfileManager(config.user);
        this.networkConnectionManager = config.networkConnectionManager ?? new BrowserNetworkConnectionManager();
        this.service = service;
        this.autoPush = config.autoPush ?? true;
        this.pushLocalChanges = debounce(() => this.synchronize(), config.autoPushDelay ?? 1000);
        this.pollingIntervalMs = config.pollingInterval && config.pollingInterval > 0 ? config.pollingInterval : null;
        this.listeners = listeners;
        this._online = this.networkConnectionManager.isOnline();
    }

    public get connected(): boolean {
        return this._connected;
    }

    public get disconnecting(): boolean {
        return this._disconnecting;
    }

    public get online(): boolean {
        return this._online;
    }

    public get syncing(): boolean {
        return this._syncing;
    }

    public get status(): SyncStatus {
        if (!this._connected) {
            return SyncStatuses.Disconnected;
        }

        if (this._syncing) {
            return SyncStatuses.Syncing;
        }

        return this._online ? SyncStatuses.Online : SyncStatuses.Offline;
    }

    public get localChangesCount(): number {
        return this.service.localChangesCount;
    }

    public get error(): unknown {
        return this._error;
    }

    public get failedDocuments(): Record<string, unknown[]> {
        return this._failures.failedDocuments;
    }

    public get failedFiles(): Record<string, unknown[]> {
        return this._failures.failedFiles;
    }

    public get activeJob(): SyncJob | null {
        return this._activeJob;
    }

    public get setupRunning(): boolean {
        return this._setupRunning;
    }

    public get setupError(): unknown {
        return this._setupError;
    }

    public get setupStatus(): SyncSetupStatus {
        return this.service.setupStatus;
    }

    public isActive(): boolean {
        return this._connected && !this._disconnecting;
    }

    public refreshLocalChanges(): Promise<void> {
        return this.service.refreshLocalChanges();
    }

    public async disconnect(options: SyncDisconnectOptions = {}): Promise<void> {
        if (options.reset && this.service.session === this) {
            this.resetOnDisconnect = true;
        }

        await this.stopSession();
    }

    public cancelScheduledPush(): void {
        this.pushLocalChanges.cancel();
    }

    public setAutoPush(autoPush: boolean): void {
        if (!this.isActive()) {
            return;
        }

        this.autoPush = autoPush;

        if (!autoPush) {
            this.cancelScheduledPush();
        }
    }

    public setAutoPushDelay(delay: number): void {
        if (!this.isActive()) {
            return;
        }

        this.cancelScheduledPush();
        this.pushLocalChanges = debounce(() => this.synchronize(), delay);
    }

    public setPollingInterval(interval: number | null): void {
        if (this.disconnecting) {
            return;
        }

        this.stopPolling();

        if (!interval || interval <= 0) {
            this.pollingIntervalMs = null;
            this._pendingPollSync = false;

            return;
        }

        this.pollingIntervalMs = interval;

        if (this.isActive()) {
            this.startPolling();
        }
    }

    public setOnline(online: boolean): void {
        if (!this.isActive()) {
            return;
        }

        const wasOnline = this._online;

        this._online = online;

        void this.emit('onUpdated', { online, status: this.status });

        if (!online) {
            this.pushLocalChanges.cancel();
        }

        if (online && !wasOnline) {
            if (this.service.setupOngoing) {
                void silenced(this.resumeSetup());

                return;
            }

            if (
                this.autoPush &&
                !this.service.syncDeferred &&
                !this.service.setupPaused &&
                this.service.setupCompleted &&
                this.localChangesCount > 0
            ) {
                this.pushLocalChanges();
            }
        }
    }

    public async getDefaultSetupContainerUrls(): Promise<SetupContainerUrls> {
        if (!this.isActive()) {
            return {};
        }

        return getDefaultSetupContainerUrls(this);
    }

    public async setup(options: SetupOptions = {}): Promise<void> {
        if (!this.isActive() || this.service.setupCompleted) {
            return;
        }

        if (this.setupPromise) {
            if (isDevelopment() && Object.keys(options).length > 0) {
                // oxlint-disable-next-line no-console
                console.warn(
                    'SyncSession.setup() was called with options while a setup is already running; the new options were ignored.',
                );
            }

            return this.setupPromise;
        }

        const newContainerUrls = options.containerUrls ? normalizeSetupContainerUrls(options.containerUrls) : undefined;
        const effectiveOptions: SetupOptions = {
            ...options,
            containerUrls: newContainerUrls ?? this.service.setupContainerUrls ?? undefined,
        };

        this.setupPromise = this.performSetup(effectiveOptions, newContainerUrls).finally(() => {
            this.setupPromise = null;
        });

        return this.setupPromise;
    }

    public async resumeSetup(): Promise<void> {
        if (
            !this.service.setupOngoing ||
            this.service.setupPaused ||
            this._setupRunning ||
            !this.isActive() ||
            !this._online
        ) {
            return;
        }

        await this.setup();
    }

    public async synchronize(): Promise<void> {
        if (!this.canSynchronize()) {
            return;
        }

        await this.asyncLock.run(async () => {
            if (!this.canSynchronize()) {
                return;
            }

            await runSync(this);
        });
    }

    public requireRemoteContainerUrl(modelClass: ModelConstructor): string {
        const syncModel =
            this.getRegisteredModels().find(({ model }) => model === modelClass) ??
            fail<never>(SoukaiError, `Failed resolving remote container for '${modelClass.modelName}' model`);

        return (
            this.service.containerUrls[modelClass.modelName]?.default ?? getDefaultRemoteContainerUrl(this, syncModel)
        );
    }

    protected async connect(onDisconnected: () => unknown): Promise<void> {
        this.onDisconnected = onDisconnected;

        await this.asyncLock.run(async () => {
            if (this.disconnecting) {
                return;
            }

            await autoCompleteMigration(this);

            if (this.disconnecting) {
                return;
            }

            this._connected = true;
            this._online = this.networkConnectionManager.isOnline();
            this._failures = emptySyncFailures();
            this.listen();
            this.startPolling();

            await this.emit('onUpdated', {
                connected: true,
                online: this._online,
                syncing: false,
                status: this.status,
                localChangesCount: this.localChangesCount,
                error: null,
                ...emptySyncFailures(),
                setupPhase: this.service.setupPhase,
                setupPaused: this.service.setupPaused,
                setupContainerUrls: this.service.setupContainerUrls,
                setupRunning: false,
                setupError: null,
                containerUrls: this.service.containerUrls,
                sources: this.service.sources,
                activeJob: null,
            });

            for (const syncModel of this.getRegisteredModels()) {
                await initializeContainerUrls(this, syncModel);
            }
        });

        await this.refreshLocalChanges();
    }

    protected get models(): SyncApplicationModel[] {
        return this.service.models;
    }

    protected getRegisteredModels(): SyncApplicationModel[] {
        return this.models.filter((syncModel) => !!syncModel.registration);
    }

    protected lock<T>(operation: () => Promise<T>): Promise<T> {
        return this.asyncLock.run(operation);
    }

    protected canSynchronize(): boolean {
        return (
            this.isActive() &&
            this.service.localUrlsMigrated &&
            !this.service.setupPaused &&
            this.online &&
            !this.syncing
        );
    }

    protected onLocalChangesUpdated(changesets: LocalChangeset[]): void {
        if (!shouldPushLocalChanges(this, changesets)) {
            return;
        }

        this.pushLocalChanges();
    }

    protected consumePendingPollSync(): boolean {
        if (!this._pendingPollSync) {
            return false;
        }

        this._pendingPollSync = false;

        return true;
    }

    protected async emit<TEvent extends keyof SyncListener>(
        event: TEvent,
        ...payload: ListenerPayload<SyncListener, TEvent>
    ): Promise<void> {
        const config = this.config;

        await this.listeners?.emit(event, ...payload);
        await (config[event] as ((...args: typeof payload) => unknown) | undefined)?.call(config, ...payload);
    }

    private async performSetup(options: SetupOptions, newContainerUrls?: SetupContainerUrls): Promise<void> {
        this._setupRunning = true;
        this._setupError = null;

        await this.emit('onUpdated', { setupRunning: true, setupError: null });

        try {
            await invade(this.service, ['startSetup']).startSetup(newContainerUrls);

            await this.asyncLock.run(async () => {
                if (!this.isActive() || this.service.setupCompleted || this.service.setupPaused) {
                    return;
                }

                if (!this.service.localUrlsMigrated) {
                    await runSetupMigration(this, options);
                }

                if (this.canSynchronize()) {
                    await runSync(this);
                }
            });
        } catch (error) {
            this._setupError = error;

            await this.emit('onUpdated', { setupError: error });

            throw error;
        } finally {
            this._setupRunning = false;

            await this.emit('onUpdated', { setupRunning: false });
        }
    }

    private startPolling(): void {
        this.stopPolling();

        if (!this.pollingIntervalMs || !this.isActive()) {
            return;
        }

        this.pollingTimer = setInterval(() => this.poll(), this.pollingIntervalMs);
    }

    private stopPolling(): void {
        if (!this.pollingTimer) {
            return;
        }

        clearInterval(this.pollingTimer);
        this.pollingTimer = null;
    }

    private poll(): void {
        if (!this.service.setupCompleted || this.service.setupPaused) {
            return;
        }

        if (this.service.syncDeferred) {
            this._pendingPollSync = true;

            return;
        }

        void this.synchronize();
    }

    private stopSession(): Promise<void> {
        if (this.disconnection) {
            return this.disconnection;
        }

        this._disconnecting = true;
        this.pushLocalChanges.cancel();
        this.stopPolling();
        this._pendingPollSync = false;
        this.unsubscribers.forEach((unsubscribe) => unsubscribe());
        this.unsubscribers = [];

        void this._activeJob?.cancel();

        return (this.disconnection = this.finishDisconnecting());
    }

    private async finishDisconnecting(): Promise<void> {
        let wasConnected = false;

        try {
            await this.asyncLock.run(async () => {
                // Wait for running operations to finish.
            });
            await this.refreshLocalChanges();
        } finally {
            wasConnected = this._connected;

            this._connected = false;
            this._disconnecting = false;
            this._online = false;
            this._syncing = false;
            this._error = null;
            this._failures = emptySyncFailures();
            this._activeJob = null;
            this._setupRunning = false;
            this._setupError = null;

            try {
                if (this.resetOnDisconnect) {
                    await invade(this.service, ['resetState']).resetState();
                }
            } finally {
                await this.onDisconnected?.();
            }
        }

        if (!wasConnected) {
            return;
        }

        await this.emit('onUpdated', {
            connected: false,
            online: false,
            syncing: false,
            status: SyncStatuses.Disconnected,
            error: null,
            ...emptySyncFailures(),
            setupRunning: false,
            setupError: null,
            activeJob: null,
        });
    }

    private listen(): void {
        const unsubscribeNetwork = this.networkConnectionManager.listen?.((online) => this.setOnline(online));

        if (unsubscribeNetwork) {
            this.unsubscribers.push(unsubscribeNetwork);
        }

        for (const { model } of this.getRegisteredModels()) {
            this.unsubscribers.push(
                model.on(
                    'created',
                    ({ model: instance }) =>
                        this.service.localUrlsMigrated && trackUnlistedContainerUrls(this, instance),
                ),
            );
        }
    }
}
