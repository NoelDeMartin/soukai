import { invade, objectFromEntries, objectWithout, required } from '@noeldemartin/utils';
import { requireLocalEngine } from 'soukai-bis/engines/state';
import MigrateLocalUrlsJob from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import type { MigrateLocalUrlsJobConfig } from 'soukai-bis/jobs/migrate-local-urls/MigrateLocalUrlsJob';
import { dispatch } from 'soukai-bis/jobs/utils';
import { isLocalUrl } from 'soukai-bis/lib/urls';
import type SyncSession from 'soukai-bis/sync/SyncSession';

import { findContainerUrls, initializeContainerUrls, setContainerUrls } from './container-urls';
import type { ModelContainerUrls } from './container-urls';
import { findTypeIndexes } from './sync';

function invaded(session: SyncSession) {
    return invade(session, ['getRegisteredModels', 'service']);
}

function getLocalRegisteredModels(session: SyncSession) {
    return invaded(session)
        .getRegisteredModels()
        .filter(({ model }) => isLocalUrl(model.defaultContainerUrl));
}

function applyCustomContainerUrls(
    session: SyncSession,
    containerUrls: Record<string, ModelContainerUrls>,
    options: SetupOptions,
): Record<string, ModelContainerUrls> {
    const customContainerUrls = { ...containerUrls };

    for (const { model } of getLocalRegisteredModels(session)) {
        const customContainerUrl =
            options.migrations?.[model.defaultContainerUrl] ?? options.containerUrls?.[model.modelName];
        const modelContainerUrls = customContainerUrls[model.modelName];

        if (!customContainerUrl || !modelContainerUrls) {
            continue;
        }

        customContainerUrls[model.modelName] = { ...modelContainerUrls, default: customContainerUrl };
    }

    return customContainerUrls;
}

async function migrateLocalUrls(
    session: SyncSession,
    containerUrls: Record<string, ModelContainerUrls>,
    options: SetupOptions,
): Promise<void> {
    const migrations = {
        ...objectFromEntries(
            getLocalRegisteredModels(session).map(({ model }) => [
                model.defaultContainerUrl,
                required(containerUrls[model.modelName]).default,
            ]),
        ),
        ...options.migrations,
    };

    if (Object.keys(migrations).length === 0 && Object.keys(options.prefixes ?? {}).length === 0) {
        return;
    }

    await invaded(session).service.withDeferredSync(() =>
        dispatch(new MigrateLocalUrlsJob({ ...objectWithout(options, ['containerUrls']), migrations })),
    );
}

async function completeMigration(session: SyncSession): Promise<void> {
    const service = invaded(session).service;

    if (!session.isActive() || service.localUrlsMigrated) {
        return;
    }

    await invade(service, ['completeMigration']).completeMigration();

    for (const syncModel of invaded(session).getRegisteredModels()) {
        if (service.containerUrls[syncModel.model.modelName]) {
            continue;
        }

        await initializeContainerUrls(session, syncModel);
    }
}

async function findSetupContainerUrls(session: SyncSession): Promise<Record<string, ModelContainerUrls> | null> {
    const { publicTypeIndexes, privateTypeIndexes } = await findTypeIndexes(session);

    if (!session.isActive()) {
        return null;
    }

    return findContainerUrls(session, [...publicTypeIndexes, ...privateTypeIndexes]);
}

export type SetupContainerUrls = Record<string, string>;

export interface SetupOptions extends MigrateLocalUrlsJobConfig {
    containerUrls?: SetupContainerUrls;
}

export function normalizeSetupContainerUrls(containerUrls: SetupContainerUrls): SetupContainerUrls {
    return Object.fromEntries(
        Object.entries(containerUrls).flatMap(([modelName, url]) => {
            const trimmed = url.trim();

            return trimmed ? [[modelName, trimmed.endsWith('/') ? trimmed : `${trimmed}/`]] : [];
        }),
    );
}

export async function requiresMigration(): Promise<boolean> {
    const containerUrls = await requireLocalEngine().getContainerUrls();

    return containerUrls.some(isLocalUrl);
}

export async function autoCompleteMigration(session: SyncSession): Promise<void> {
    const service = invaded(session).service;

    if (service.localUrlsMigrated || (await requiresMigration()) || session.disconnecting) {
        return;
    }

    await invade(service, ['completeMigration']).completeMigration();
}

export async function getDefaultSetupContainerUrls(session: SyncSession): Promise<SetupContainerUrls> {
    const localModels = getLocalRegisteredModels(session);

    if (localModels.length === 0) {
        return {};
    }

    const containerUrls = await findSetupContainerUrls(session);

    if (!containerUrls) {
        return {};
    }

    return objectFromEntries(
        localModels.map(({ model }) => [model.modelName, required(containerUrls[model.modelName]).default]),
    );
}

export async function runSetupMigration(session: SyncSession, options: SetupOptions = {}): Promise<void> {
    const defaultContainerUrls = await findSetupContainerUrls(session);

    if (!defaultContainerUrls) {
        return;
    }

    const containerUrls = applyCustomContainerUrls(session, defaultContainerUrls, options);

    await migrateLocalUrls(session, containerUrls, options);
    await setContainerUrls(session, containerUrls);
    await completeMigration(session);
}
