import { invade } from '@noeldemartin/utils';
import type { LocalChangeset } from 'soukai-bis/engines/LocalEngine';
import type SyncSession from 'soukai-bis/sync/SyncSession';

function invaded(session: SyncSession) {
    return invade(session, ['autoPush', 'previousSyncPendingChangesets', 'service']);
}

export function haveSameChangesets(changesets: LocalChangeset[], otherChangesets: LocalChangeset[]): boolean {
    return (
        changesets.length === otherChangesets.length &&
        changesets.every((changeset, index) => changeset.date.getTime() === otherChangesets[index]?.date.getTime())
    );
}

export function shouldPushLocalChanges(session: SyncSession, changesets: LocalChangeset[]): boolean {
    const { autoPush, previousSyncPendingChangesets, service } = invaded(session);

    return (
        session.isActive() &&
        session.online &&
        autoPush &&
        !service.syncDeferred &&
        !service.setupPaused &&
        service.setupCompleted &&
        !session.syncing &&
        changesets.length > 0 &&
        !haveSameChangesets(changesets, previousSyncPendingChangesets)
    );
}
