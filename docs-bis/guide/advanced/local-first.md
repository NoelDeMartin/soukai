# Local-first

[Local-first](http://inkandswitch.com/local-first/) is a software architecture that puts data ownership and sovereignty at its center, and it's the perfect companion for Solid applications. Essentially, it's all about being able to use software completely offline, and having changes synchronize seamlessly in the background.

With Soukai, making a local-first application is very easy, because it provides a first-party CRDT (Conflict-Free Replicated Datatype) for working with Solid.

If you're interested in learning more about local-first and how it works with Solid, check out this presentation:

<iframe class="aspect-video w-full" src="https://www.youtube.com/embed/vYQmGeaQt8E?si=ZqZkScUuZa2I6GGV" title="Solid CRDTs in Practice" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>

In particular, these are some of the design decisions that guided Soukai's local-first approach:

- Support both local-first and standard Solid apps that rely on having a network connection, making CRDTs optional. This ensures that data remains interoperable with other apps.
- Each RDF resource represents its own CRDT history, instead of having a single CRDT graph for the entire POD.
- Follow a "Sync the world" strategy, all the data relevant to an application should be pulled into every device; not just the data that's visited. This means the app can be used completely offline after its initial Sync.

## History tracking

Local-first behavior is opted in by activating history tracking. You can enable it in the model schema:

```ts
import { defineSchema } from 'soukai-bis';
import { string } from 'zod';

export default defineSchema({
    history: true,
    fields: {
        name: string(),
    },
});
```

Once this is enabled, any changes that are made to the model will create new operations using the built-in `operations` relation. This relation isn't loaded by default, if you want to inspect it you'll need to load it explicitly:

```ts
const alice = await Person.create({ name: 'Alice' });

await alice.update({ name: 'Alice Cooper' });

const operations = await alice.loadRelation('operations');

console.log(operations.length);
// console output: 2
```

Operations are stored in the same document as the model, so any device with access to the document can merge them. When a document is synchronized, the model attributes are updated with the result of applying all the operations.

### Immutable models

If a model is only ever created and deleted (never updated), you don't need history tracking or automatic timestamps. You can declare it as immutable instead:

```ts
import { defineSchema } from 'soukai-bis';
import { url } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'FollowAction',
    immutable: true,
    fields: {
        followee: url(),
    },
});
```

Setting `immutable: true` sets the following defaults and enforces immutability (updating an existing instance will throw a `SoukaiError`):

- `history: false` (cannot be combined with `history: true`)
- `timestamps: false` (can still be overridden, e.g. `timestamps: [TimestampFields.CreatedAt]`)
- `tombstone: 'auto'` (leaves a tombstone when synchronized in a local-first setup, and deletes cleanly when used online-only)

## Synchronization

The typical setup for a local-first application is to store all the data in a local engine, and synchronize it with the user's Solid POD when they are online.

You can use the `Sync` service to manage the synchronization lifecycle.

::: details Lifecycle diagram

<img class="diagram light-only" src="/diagrams/sync-states.svg" alt="Sync states diagram">
<img class="diagram dark-only" src="/diagrams/sync-states-dark.svg" alt="Sync states diagram">

:::

### Configuration

First, declare how your models synchronize using the `static sync` property:

```ts
import Model from './Task.schema';

export default class Task extends Model {
    public static sync = true;
}
```

The `static sync` property accepts:

- `undefined` (default): Synchronize the model without registering it in the type index (useful for models stored inside other models' documents).
- `true`: Synchronize the model and register its container in the user's type indexes.
- `false`: Do not synchronize the model at all.
- An object (or `defineSync({ ... })`) with the following options:
    - `path`: The path of the container, relative to the user's storage. Defaults to the [default container name](../core-concepts/models.md#containers) of the model.
    - `public`: Whether to register the container in the public type index (defaults to `false`, using the private type index).
    - `singleton`: Register each model individually (`mode: 'instance'`) instead of its container.
    - `files`: Files aren't synchronized by default. Pass `true`, a strategy (`FilesSyncStrategies.Container` or `FilesSyncStrategies.Document`), a config object, or an array of config objects. Only file metadata is stored locally unless `availableOffline: true` is set.

`static sync` is not inherited by subclasses—each model class must declare its own `static sync` if it should be registered or excluded.

Then configure a local engine as the default, boot your models, and boot the `Sync` service (all synced models must be booted before calling `Sync.boot()`):

```ts
setEngine(new IndexedDBEngine());
bootModels({ Task });

await Sync.boot({
    storageProvider: new LocalStorageSyncStorageProvider(),
});
```

You can also pass `models` explicitly to `Sync.boot()` if you want to override automatic model discovery.

The `storageProvider` is where the service persists its state between sessions, such as the [setup](#connecting-setup) progress, which containers are used by each model, and any [sources](#sources) you've added. You can use the built-in `LocalStorageSyncStorageProvider` to keep data in `localStorage`, or write your own by implementing the `SyncStorageProvider` interface (`getState()` and `setState()`).

### Connecting & Setup

Once the service is booted, users can start using your application without being logged in, and models will be created in local containers (for example, `local://tasks/`).

Once they log in, you can configure a [remote engine](../core-concepts/engines.md#remote-engine) with their authenticated fetch, and start a session connecting to their POD:

```ts
setRemoteEngine(new SolidEngine({ fetch: authenticatedFetch }));

const session = await Sync.connect({ user: userProfile });
```

The first time users connect to a POD, the data they created before logging in still has local urls, so it can't be pushed as is. Before synchronizing, each local container needs to be mapped to a remote container in the user's POD, and all the local urls rewritten to match. Then, the first synchronization will merge the local data with the data that's already in the POD. These two phases are what we call the setup.

You can trigger this process using the `setup()` method:

```ts
await session.setup();
```

If the user didn't create any data before connecting, there's nothing to rewrite, so `connect()` completes the migration phase automatically and (since `resumeSetupOnConnect` defaults to `true`) immediately starts the initial synchronization. If the user does have local data—or if you pass `resumeSetupOnConnect: false`—it's up to you to decide when to call `setup()`. Calling `setup()` while a setup is already running returns the in-flight promise and ignores any new options. If the setup is interrupted after migrating local urls (for example, if the first synchronization fails or the device is offline), calling `setup()` again will skip the migration and resume directly from the synchronization phase.

The setup will be completed once the first synchronization succeeds. This can take a while if the POD already has a lot of data, so you may want to block the application until it's done. You can check the progress using `Sync.setupPhase`, which will be `null` before setup starts, `'started'` during migration, `'migrated'` until the first synchronization succeeds, and `'completed'` afterwards. You can also use `Sync.setupStatus` (`'pending'`, `'syncing'`, `'paused'`, `'offline'`, `'disconnected'`, `'failed'`, or `'completed'`) and the `Sync.setupOngoing`, `Sync.localUrlsMigrated`, `Sync.setupCompleted`, `Sync.setupPaused`, `Sync.setupRunning`, and `Sync.setupError` helpers.

Ongoing setups are automatically resumed when connecting (unless `resumeSetupOnConnect: false` is passed) and when coming back online. You can also call `session.resumeSetup()` manually, or pause an ongoing setup with `Sync.pauseSetup()`. Calling `Sync.pauseSetup()` cancels any active synchronization job; if local url migration is currently in progress, the pause takes effect once migration finishes and skips the initial synchronization step.

### Synchronizing

Once the setup is completed, you can trigger a synchronization at any time:

```ts
await session.synchronize();
```

This will pull changes from the POD into the local engine, push local changes to the POD, and merge the CRDT operations of documents modified in both places. It will also register the containers of your models in the user's type indexes, if they aren't registered already.

Once the setup is completed, local changes will also be synchronized automatically in the background. You can disable this with the `autoPush` option when connecting, or calling `session.setAutoPush(false)`. By default, pushes are debounced by 1000ms; you can customize this with the `autoPushDelay` option or `session.setAutoPushDelay()`. You can also configure periodic polling with `pollingInterval` (in milliseconds) or `session.setPollingInterval()`, and defer automatic pushes and polling during batch operations with `Sync.withDeferredSync()`.

#### Sources

By default, the data to synchronize is found using the user's type indexes. But you can also add other sources, such as a container that isn't registered or that someone else shared with the user:

```ts
await Sync.addSource({
    containerUrl: 'https://bob.example.com/movies/',
    models: [Movie],
});
```

You can also use `instanceUrl` instead of `containerUrl` to synchronize a single document.

Sources are persisted between sessions, and their changes are synchronized in both directions. However, they aren't added to the type indexes, so other devices and applications won't find them. Any data outside the user's storage is considered external, and you can handle its [errors](#errors) separately.

To stop synchronizing a source, call `Sync.removeSource()`. This will also delete its local data, including any changes that haven't been pushed yet, unless it overlaps with something that is still being synchronized.

### Disconnecting

When the user logs out, remember to disconnect:

```ts
await session.disconnect({ reset: true });
```

This will cancel any synchronization in progress, and the `reset` option will reset the sync state as if the setup had never been completed. Local data will be kept, so if a different user may log in next, you should also clear the local engine (for example, calling `clear()` on the `IndexedDBEngine`).

### State & updates

You can use the `Sync` service to check the state that's persisted between sessions, such as `setupPhase`, `setupPaused`, `setupContainerUrls`, `containerUrls`, and `sources`, as well as `status`, `localChangesCount`, and the active `session` (which will be `null` when disconnected).

Sessions have their own state, which you can use to show the synchronization status in your application:

- `connected`: Whether the session has finished connecting.
- `online`: Whether the device is online, tracked via `BrowserNetworkConnectionManager` (or a custom `networkConnectionManager`) by default. You can also update it with `setOnline()`.
- `syncing`: Whether a synchronization is in progress.
- `status`: Summary status (`'disconnected'`, `'offline'`, `'online'`, or `'syncing'`).
- `localChangesCount`: The number of local changes that haven't been pushed yet.
- `error`: The error of the last synchronization, if it failed.
- `failedDocuments` and `failedFiles`: The documents and files that couldn't be synchronized in the last synchronization, indexed by url (see [Errors](#errors)).

In order to be notified when any of these change, you can pass listeners when connecting:

```ts
await Sync.connect({
    user: userProfile,
    onUpdated: (changes) => console.log('Session updated', changes),
    onSyncCompleted: ({ cancelled, error, registrationError, failures }) =>
        console.log('Sync completed', { cancelled, error, registrationError, failures }),
});
```

Or add them to the `Sync` service, so that they are preserved across sessions:

```ts
Sync.listeners.add({
    onSessionStarted: (session) => console.log('Session started', session),
    onSessionEnded: (session) => console.log('Session ended', session),
    onUpdated: (changes) => console.log('Sync updated', changes),
});
```

### Errors

A synchronization won't stop because a single document or file fails to sync (for example, because the POD rejects the request). Instead, it will continue with the rest, and the failed local changes will remain pending until the next synchronization.

You can find out which ones failed using the `failedDocuments` and `failedFiles` properties of the session, which contain all the errors of each url. These are updated during the synchronization, and cleared when a new one starts. If you want to be notified every time an error happens, you can also use the `onDocumentFailed` and `onFileFailed` listeners:

```ts
await Sync.connect({
    user: userProfile,
    onDocumentFailed: ({ url, error }) => console.warn(`Document ${url} failed to sync`, error),
    onFileFailed: ({ url, error }) => console.warn(`File ${url} failed to sync`, error),
});
```

Keep in mind that the same url can fail more than once in the same synchronization (for example, a container that fails when pulling remote changes and again when pushing local changes), so these listeners will be called once per error, not once per url.

However, if too many documents or files fail, the synchronization will be aborted. In that case, `onSyncFailed` will be called with an error whose `cause` is an [`AggregateError`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/AggregateError) containing all the underlying errors, and the session `error` will be set.

By default, this will happen after 10 documents or files fail, but you can change it with the `maxErrors` option when connecting:

```ts
await Sync.connect({
    user: userProfile,
    maxErrors: 20,
});
```

Only errors in the user's storage count towards this limit, so a broken POD from a third party can't abort the synchronization of the user's own data. But if your application relies on [external data](#sources), you can set a separate limit with the `maxExternalErrors` option (by default, there isn't any):

```ts
await Sync.connect({
    user: userProfile,
    maxExternalErrors: 20,
});
```

Keep in mind that reaching either limit aborts the entire synchronization, so local changes may not be pushed.

Failures in external data are reported like any other, but you can tell them apart with the `isExternal` property of the `onDocumentFailed` and `onFileFailed` events:

```ts
await Sync.connect({
    user: userProfile,
    onDocumentFailed: ({ url, error, isExternal }) => {
        if (isExternal) {
            console.warn(`External document ${url} failed to sync`, error);

            return;
        }

        console.error(`Document ${url} failed to sync`, error);
    },
});
```

## Deletions

In a pure local-first approach, you wouldn't be able to delete documents, given that CRDT operations are supposed to be immutable. However, given the privacy concerns of Solid, this library allows you to delete models. In order to make sure that these are not re-created on sync, models with history tracking will leave a `crdt:Tombstone` behind:

```ts
await alice.delete(); // This will delete all data and operations from alice, and leave a crdt:Tombstone with the deletion date.
```

When the model is synchronized, its data is removed from the local engine right away, and the tombstone is written to the POD on the next synchronization. Models that were never pushed to the POD don't need a tombstone at all.

This behavior can be configured using the `tombstone` option in the schema:

- `'auto'` (default): leaves a `crdt:Tombstone` when the model is synchronized in a local-first setup, and deletes cleanly without a tombstone when used directly with an online engine.
- `true` (default when `history: true`): always leaves a `crdt:Tombstone` when deleting a model.
- `false`: disables tombstones completely (not recommended for synced models).

```ts
import { defineSchema } from 'soukai-bis';
import { string } from 'zod';

export default defineSchema({
    history: true,
    tombstone: 'auto',
    fields: {
        name: string(),
    },
});
```

### Soft deletes

If you'd rather keep the data around, models with history tracking and timestamps can also be soft deleted. This will store the deletion date in the model metadata, and create a `crdt:DeleteOperation` so that it is merged properly on sync:

```ts
await alice.softDelete();

console.log(alice.isSoftDeleted());
// console output: true
```

Soft deleted models will be ignored when using `find()`, `all()`, and loading relations. If you want to retrieve them, you can use the `includeSoftDeleted` option:

```ts
await Person.find(alice.url); // null
await Person.find(alice.url, { includeSoftDeleted: true }); // alice
await Person.all({ includeSoftDeleted: true }); // [alice, ...]
```

And they can be restored at any time, creating a `crdt:RestoreOperation`:

```ts
await alice.restore();
```

By default, calling `delete()` on a model will delete it permanently, but you can change this behavior by calling `useSoftDeletes()`:

```ts
Person.useSoftDeletes();

await post.delete(); // Deleted permanently.
await alice.delete(); // Soft deleted.
await alice.forceDelete(); // Deleted permanently.
```

## Conflicts

In a pure local-first scenario, there should never be any conflicts (that's what the C in CRDTs stands for!). However, given the privacy considerations of Solid and personal data, this library does allow [deleting data for good](#deletions). That's why one of the design decisions was that "each RDF resource represents its own CRDT history".

By default, deletions are just propagated to other devices; but you may want to ask users before deleting something that was modified locally. You can do that using the `resolveConflict` callback:

```ts
import { Sync, isFileConflict } from 'soukai-bis';

await Sync.connect({
    // ...
    resolveConflict: async (conflict) => {
        if (isFileConflict(conflict)) {
            const message = `Keep your local version of ${conflict.url}?`;

            return confirm(message) ? 'keep-local' : 'keep-remote';
        }

        const message = `${conflict.resourceUrl} has conflicts, delete it?`;

        return confirm(message) ? 'delete' : 'restore';
    },
});
```

Conflicts can affect resources or files, and you can tell them apart with their `type` or using the `isResourceConflict()` and `isFileConflict()` helpers:

- **Resources** (`'resource-deleted-remotely'` or `'resource-deleted-locally'`): An RDF resource has been deleted in one place and modified in another. You can resolve them returning `'delete'` or `'restore'`, and they have the following properties:
    - `resourceUrl`: The url of the deleted resource.
    - `model`: The affected model instance, if it could be resolved.
    - `localDocument` and `remoteDocument`: The local and remote versions of the document containing the resource.
- **Files** (`'file-modified'`, `'file-deleted-remotely'`, or `'file-deleted-locally'`): A [synchronized file](#configuration) has been modified on one side, and modified or deleted on the other. Since files don't track their history, they can't be merged, so the local version wins by default. You can resolve them returning `'keep-local'` or `'keep-remote'`, and they have the following properties:
    - `url`: The url of the file.
    - `localFile`: The local file.
    - `remoteUpdatedAt`: The date when the remote file was last modified, if it's known.
