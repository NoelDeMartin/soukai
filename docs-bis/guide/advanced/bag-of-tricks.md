# Bag of Tricks

This page gathers some low-level or niche functionality that you won't need most of the time, but can be useful in specific situations.

## Typing relation parents

[Relation instances](../core-concepts/relations.md#relation-instances) are typed automatically from the schema. However, their parent will be typed using the model defined in the schema, rather than your model class. So if you need to access methods or getters defined in your class through `relation.parent`, you can declare the relation instances manually:

::: code-group

```ts [User.ts]
import type { HasManyRelation } from 'soukai-bis';

import type Post from './Post';
import Model from './User.schema';

export default class User extends Model {
    declare public readonly relatedPosts: HasManyRelation<this, Post, typeof Post>;
}
```

```ts [Post.ts]
import type { BelongsToOneRelation } from 'soukai-bis';

import Model from './Post.schema';
import type User from './User';

export default class Post extends Model {
    declare public readonly relatedAuthor: BelongsToOneRelation<this, User, typeof User>;
}
```

:::

Each relation helper has its own relation class (`HasManyRelation` for `hasMany`, `BelongsToOneRelation` for `belongsToOne`, etc.), and they all take the same type arguments: the parent model, the related model, and the related model class.

## Using a different engine

If you need to use a different engine for a particular operation, you can use the `runWithEngine` helper. For the code running inside the callback, the default engine will be replaced with the given one. However, keep in mind that this relies on async context tracking, so you'll need to configure an `AsyncContextManager` with `setAsyncContextManager` first (for example, using Node's `AsyncLocalStorage`):

```ts
import { AsyncLocalStorage } from 'node:async_hooks';

import type { SoukaiAsyncContext } from 'soukai-bis';

const storage = new AsyncLocalStorage<SoukaiAsyncContext>();

setAsyncContextManager({
    runWithValue: (context, operation) => storage.run(context, operation),
    getValue: () => storage.getStore(),
});

await runWithEngine(new InMemoryEngine(), () => User.create({ name: 'John Doe' }));
```

## Disabling change tracking and tombstones

If you need to modify models without updating automatic timestamps or recording CRDT history operations (for example, during background maintenance or migrations), you can use `runWithChangeTrackingDisabled`. Like `runWithEngine`, this relies on the configured `AsyncContextManager` and applies to all models modified inside the callback:

```ts
await runWithChangeTrackingDisabled(async () => {
    await user.update({ name: 'Jane Doe' });
});
```

Similarly, models with history leave a tombstone behind when they're deleted, so that other devices know about it when they synchronize. If you want to delete them without a trace (for example, when purging data that was never shared), you can use `runWithTombstonesDisabled`:

```ts
await runWithTombstonesDisabled(async () => {
    await user.delete();
});
```

Keep in mind that this only applies to tombstones, so changes are still tracked inside the callback (unless you also use `runWithChangeTrackingDisabled`).

## Converting to and from RDF

Engines take care of reading and writing RDF, so you won't usually deal with it directly. But if you want to inspect the RDF of a model, or you already have some RDF that you obtained elsewhere, you can convert between the two yourself.

To get the RDF of a model, you can use the `toRDF()` method, which returns an array of [RDF/JS quads](https://rdf.js.org/data-model-spec/), or the `toTurtle()` and `toJsonLD()` methods. These include the whole document of the model, so you'll also get any other models stored in the [same document](../core-concepts/relations.md#using-the-same-document) (such as its metadata):

```ts
console.log(await user.toRDF());
console.log(await user.toTurtle());
console.log(await user.toJsonLD());
```

All three methods include any timestamp metadata and CRDT operations by default. You can omit either one.

- `timestamps: false` omits timestamp metadata.
- `history: false` omits CRDT operations.

`toJsonLD()` returns an `@graph`. Pass `ids: false` to omit model URLs. External URLs stay intact, and blank-node labels preserve internal links.

```ts
const jsonld = await recipe.toJsonLD({
    ids: false,
    timestamps: false,
    history: false,
});
```

If you'd rather get a tree than a flat list of resources, pass `framed: true`. The result starts at the model, uses compact property names, and embeds related models from the same document under the name of their relation (or the RDF property, for `belongsTo*` relations):

```ts
const jsonld = await movie.toJsonLD({
    framed: true,
    ids: false,
    timestamps: false,
    history: false,
});

// {
//     '@context': {
//         '@vocab': 'https://schema.org/',
//         'action': { '@reverse': 'object' },
//     },
//     '@type': 'Movie',
//     'name': 'Spirited Away',
//     'action': {
//         '@type': 'WatchAction',
//         'startTime': {
//             '@type': 'http://www.w3.org/2001/XMLSchema#dateTime',
//             '@value': '2020-01-01T00:00:00.000Z',
//         },
//     },
// }
```

Models that appear more than once are only embedded the first time, and referenced by `@id` everywhere else. Models from the same document that aren't linked with the exported model are listed under `@included`.

To go the other way around, there are four static entry points for the different RDF representations:

- `Model.fromRDF(quads)` — from an array of RDF/JS quads
- `Model.fromTurtle(turtle, { baseIRI? })` — from Turtle (relative IRIs resolve against the url passed to `find()`, unless `baseIRI` is specified)
- `Model.fromJsonLD(json, { baseIRI? })` — from JSON-LD
- `Model.fromDocument(document)` — from a `SolidDocument` (from `@noeldemartin/solid-utils`)

Each returns a builder with methods for restoring existing models, instantiating new unsaved models, or importing and saving them directly:

```ts
// Restore existing models (exists() === true, keeps original urls)
const user = await User.fromRDF(quads).find('https://example.org/users/john#it');
const user = await User.fromTurtle(turtle).find('https://example.org/users/john#it');
const user = await User.fromJsonLD(json).find(); // defaults to "@id", or pass a url
const user = await User.fromDocument(document).find('https://example.org/users/john#it');

const users = await User.fromRDF(quads).all();
const users = await User.fromTurtle(turtle, { baseIRI }).all();
const users = await User.fromJsonLD(json).all();
const users = await User.fromDocument(document).all();

// Create new unsaved models in memory (exists() === false, urls will be minted on save)
const draft = await User.fromJsonLD(externalJson).newInstance();
const drafts = await User.fromTurtle(turtle).newInstances();

// Import and save directly to the engine (mints fresh urls)
const saved = await User.fromJsonLD(externalJson).create();
const savedMany = await User.fromTurtle(turtle).createMany();
```

Single-model methods return `null` if the resource doesn't match the [RDF classes](../core-concepts/models.md#classes) of the model, and relations stored in the same document will be [autoloaded](../core-concepts/relations.md#autoloading) as usual. With `newInstance()` / `newInstances()` (and `create()` / `createMany()`), blank nodes and missing `@id`s are supported and same-document relations are reset so saving mints fresh urls for the whole graph.

Soft deleted models will be ignored unless you pass the `includeSoftDeleted` option, same as [when reading models](./local-first.md#soft-deletes).

## Content negotiation

When reading documents, `SolidEngine` always requests Turtle (`Accept: text/turtle`). But some servers ignore this header, for example when documents are static files. For that reason, responses are parsed using their `Content-Type`:

- `text/turtle` is parsed as Turtle.
- `application/ld+json` is parsed as JSON-LD.
- Anything else is also parsed as Turtle, including responses without a `Content-Type`.

Keep in mind that remote JSON-LD contexts are never downloaded, so parsing a document that uses them will fail. The only exception is `https://schema.org`, which is built-in. This also applies when [converting from JSON-LD](#converting-to-and-from-rdf) with `Model.fromJsonLD()`.

## Finding models in documents

Models are [resources, not documents](../solid-protocol/mental-model.md#models-are-resources), so `find()` expects the url of a resource (such as `https://example.org/users/john#it`). But sometimes you'll only have the url of a document, for example if it was shared by a user or created with a different application. In those cases, you can use the `followMainResource` option:

```ts
const user = await User.find('https://example.org/users/john', { followMainResource: true });

console.log(user?.url); // https://example.org/users/john#it
```

This will look for a model with the exact url first, and then try the main resources declared in the document:

1. The root `@id`, if the document was [served as JSON-LD](#content-negotiation). This only works reading documents with a `SolidEngine`, because local engines don't store the original format.
2. The `foaf:primaryTopic` of the document, in any format (Soukai can also write it, using [document links](#document-links)).

Only resources within the same document are followed, and they still need to match the [RDF classes](../core-concepts/models.md#classes) of the model. Otherwise, you'll get `null` as usual (or an error, using `findOrFail()`).

## Fixing malformed attributes

When reading documents created by other applications, RDF values may use the wrong term type or datatype (for example, storing a `z.url()` field as a string literal `"https://..."` instead of a named node `<https://...>`, or an untyped literal for a `z.date()`). Soukai still parses these values leniently, and tracks which fields were malformed so you can fix them when needed:

```ts
const movie = await Movie.find('https://example.org/movies/spirited-away#it');

if (movie?.hasMalformedAttributes()) {
    console.log(movie.getMalformedAttributes()); // ['imageUrl']

    movie.fixMalformedAttributes();

    await runWithChangeTrackingDisabled(() => movie.save());
}
```

Calling `fixMalformedAttributes()` marks the malformed fields as dirty so the next `save()` rewrites them with their canonical RDF representation. Wrapping `save()` in [`runWithChangeTrackingDisabled`](#disabling-change-tracking) avoids bumping timestamps or recording CRDT history operations for the cleanup.

If you're using [local-first synchronization](./local-first.md), you can opt in to fixing malformed attributes automatically during sync — either globally in `Sync.boot()` or per model:

```ts
await Sync.boot({
    storageProvider,
    fixMalformedAttributes: true,
    models: [
        { model: Movie, registration: true },
        { model: Note, registration: true, fixMalformedAttributes: false },
    ],
});
```

## Disabling computed attribute refreshes

When you're doing a lot of changes at once, refreshing [computed attributes](./caching.md) after each operation can be wasteful. In those cases, you can disable refreshes and relation loading temporarily, and update the values once you're done:

```ts
import { ComputedAttribute } from 'soukai-bis';

ComputedAttribute.disableRefreshes();
ComputedAttribute.disableLoadingRelations();

try {
    for (const title of ['One', 'Two', 'Three']) {
        await user.relatedPosts.create({ title, content: '...' });
    }
} finally {
    ComputedAttribute.enableRefreshes();
    ComputedAttribute.enableLoadingRelations();
}

await user.postTitles.updateValue({ refresh: true });
```

## Deferring auto-push

When using [local-first synchronization](./local-first.md) with `autoPush` enabled, local changes are pushed automatically after a short debounce. During heavy batch operations (such as imports or bulk metadata updates), you can defer auto-push with `Sync.withDeferredAutoPush` so changes are pushed once the operation finishes:

```ts
import { Sync } from 'soukai-bis';

await Sync.withDeferredAutoPush(async () => {
    for (const title of ['One', 'Two', 'Three']) {
        await Post.create({ title });
    }
});
```

If an operation can't easily be wrapped in a single callback, you can also control deferral manually with `Sync.deferAutoPush()` and `Sync.resumeAutoPush()`. Calls are reference-counted, so nested or overlapping operations will keep auto-push deferred until the last one resumes, and nothing is pushed if `autoPush` is disabled or no local changes were made.

## Marking models for deletion

Instead of deleting a model right away, you can also mark it for deletion using the `markForDeletion` method. The model will be deleted the next time it's saved:

```ts
user.markForDeletion();

// The model will be deleted from the engine at this point.
await user.save();
```

You can check whether a model has been marked for deletion with `isMarkedForDeletion`, and undo it with `unmarkForDeletion`.

This is mostly useful with models stored in the [same document](../core-concepts/relations.md#using-the-same-document) as their parent, because it allows you to delete them and save other changes in a single request when the parent is saved. That's also what happens when you call `detach` on a relation with the `{ delete: true }` option.

## Server-side url minting

Model urls are usually [minted in the client](../core-concepts/models.md#urls). If you'd rather let the POD decide the url, you can use `postToContainer` instead of `createAt`:

```ts
const person = await Person.postToContainer('https://example.org/people/', { name: 'Alice' });

console.log(person.url);
```

When using a `SolidEngine`, this will send a `POST` request to the container, using the slug of the url that would have been minted as a suggestion (in the `Slug` header). The POD may use a different url, and the model will be updated to reflect the one it chose. Other engines will simply create the document with the proposed url.

You can also do this with an existing instance, using the `postToContainer` option of the `save` method:

```ts
const alice = new Person({ name: 'Alice' });

await alice.save({ containerUrl: 'https://example.org/people/', postToContainer: true });
```

If you want to do this for all the models of a given class, you can [disable url minting](../core-concepts/models.md#disabling-url-minting) in the schema instead.

## Document links

When a model creates a new document on a Solid POD (either directly with `SolidEngine` or when pushed via `SyncJob`), Soukai links the document to its primary resource whenever the resource url has a hash fragment (such as `#it`). By default, it adds `foaf:primaryTopic` from the document to the resource and `schema:mainEntityOfPage` from the resource to the document:

```turtle
@prefix foaf: <http://xmlns.com/foaf/0.1/>.
@prefix schema: <https://schema.org/>.

<> foaf:primaryTopic <#it> .

<#it>
    a foaf:Person ;
    foaf:name "Alice" ;
    schema:mainEntityOfPage <> .
```

You can configure or disable this behavior with the `rdfDocumentLinks` option in the schema:

```ts
import { defineSchema } from 'soukai-bis';
import { string } from 'zod';

// Disable document links
export default defineSchema({
    rdfDocumentLinks: false,
    fields: { name: string() },
});

// Customize predicates in either direction
export default defineSchema({
    rdfDocumentLinks: {
        documentToResource: ['foaf:primaryTopic', 'schema:mainEntity'],
        resourceToDocument: ['schema:mainEntityOfPage'],
    },
    fields: { name: string() },
});
```

Keep in mind that document links are only written to Solid PODs—they are omitted from local engines and when [converting to RDF](#converting-to-and-from-rdf), and they aren't tracked by CRDT history.

## Namespacing browser storage

In the browser, Soukai stores everything in an IndexedDB database called `soukai`. This includes the documents of the `IndexedDBEngine`, the [local changes](./local-first.md#synchronizing) pending to be synchronized, and the [computed attributes](./caching.md) cache. It also uses a `BroadcastChannel` named after it to keep browser tabs in sync.

Given that IndexedDB is scoped by origin, this means that different applications served from the same origin will share their data. This is common during development (for example, when you're running multiple apps on `localhost`), or when apps are hosted under different paths in the same domain.

To avoid conflicts, you can change the namespace with `setNamespace`:

```ts
import { setNamespace } from 'soukai-bis';

setNamespace('my-app');
```

Make sure to call it when your application boots, before any data is read or written.

> [!WARNING] ⚠️ Running multiple apps in a single origin is not safe
> Changing the namespace only prevents applications from mixing up their data by accident; but browsers still isolate storage by origin, so any application served from the same origin will be able to read others' data (as well as their `localStorage`, cookies, etc.).
>
> Given that this data comes from your users' PODs, this can be a privacy and security concern.
>
> If you don't trust all the applications served from an origin, make sure to serve yours from its own origin (for example, using a subdomain such as `my-app.example.org` instead of a path like `example.org/my-app/`).
