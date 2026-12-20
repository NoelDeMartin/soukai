import 'soukai-bis/patch-zod';
import 'fake-indexeddb/auto';
import '@noeldemartin/solid-utils/setup-vitest';
import { invade, silenced } from '@noeldemartin/utils';
import InMemoryEngine from 'soukai-bis/engines/InMemoryEngine';
import { setEngine, setRemoteEngine } from 'soukai-bis/engines/state';
import { setAsyncContextManager } from 'soukai-bis/lib/context';
import SoukaiIndexedDB from 'soukai-bis/lib/internals/SoukaiIndexedDB';
import { setNamespace } from 'soukai-bis/lib/namespace';
import { setRDFPrefixAliases } from 'soukai-bis/lib/rdf-prefix-aliases';
import ComputedAttribute from 'soukai-bis/models/computed-attributes/ComputedAttribute';
import ComputedAttributesCache from 'soukai-bis/models/computed-attributes/ComputedAttributesCache';
import { bootCoreModels } from 'soukai-bis/models/core';
import { resetModelListeners } from 'soukai-bis/models/events';
import { forgetAuthorizationProtocols } from 'soukai-bis/models/internals/permissions';
import Sync from 'soukai-bis/sync/Sync';
import { beforeEach } from 'vitest';

export type { VitestSolidMatchers } from '@noeldemartin/solid-utils/setup-vitest';

beforeEach(async () => {
    resetSync();

    await SoukaiIndexedDB.close();
    SoukaiIndexedDB.reset();
    await SoukaiIndexedDB.clear();

    ComputedAttributesCache.reset();
    ComputedAttribute.reset();

    resetModelListeners();
    setNamespace('soukai');
    setEngine(new InMemoryEngine());
    setRemoteEngine(null);
    setRDFPrefixAliases({});
    forgetAuthorizationProtocols();
    setAsyncContextManager(undefined);

    bootCoreModels({ reset: true });
});

function resetSync(): void {
    const sync = invade(Sync.requireInstance(), ['cleanup']);

    // Not awaited, so that a session stuck in a previous test can't block the next one.
    if (sync.session) {
        void silenced(sync.session.disconnect());
    }

    sync.cleanup();
    Sync.reset();
}
