# Relations

When you start using this library, you should be able to get by only with models and engines. But often, you'll find that models link to other; and keeping track of the relations and foreign fields can be tedious. Soukai relations make this a lot easier.

To get an idea of how they work, let's say you are implementing a Blog and have a `Post` and `User` models. This is how you could create and read posts for a user:

```ts
// Create a post...
await Post.create({ title: '...', authorUrl: user.url });

// Get user posts...
const posts = (await Post.all()).filter((post) => post.authorUrl === user.url);
```

Using relations, this can be a lot simpler:

```ts
// Create a post...
await user.relatedPosts.create({ title: '...' });

// Get user posts...
await user.loadRelation('posts');

const posts = user.posts;
```

In this small example, it may seem like relations are not that useful. But in a real application, where the logic is split in different modules and keeping track of the data isn't so straightforward, they can be life savers.

## Definition

Conceptually, there are three types of relations: One-to-one, One-to-many and Many-to-many. But this taxonomy can be limiting to declare relations in our data modeling. This is because models can hold array fields, and the same relation can be represented in multiple ways.

For example, imagine that you have a `Post` model and a `User` model. Conceptually, a user can write many posts and a post can have a single author (a user). This is a One-to-many relation, one user (the author) to many posts. However, there are different ways to model this relation:

- The post model could have an `authorUrl` field.
- The user model could have a `postUrls` array field.
- Both `authorUrl` and `postUrls` could be declared.

For this reason, it's more useful to declare relations in each model indicating how they reference each other. You can do it using the following 4 helpers:

|                 | A model references | A model is referenced by |
| --------------- | ------------------ | ------------------------ |
| One model       | `belongsToOne`     | `hasOne`                 |
| Multiple models | `belongsToMany`    | `hasMany`                |

The 3 scenarios we explored above would be declared as:

- A post `belongsToOne` user and a user `hasMany` posts.
- A user `belongsToMany` posts and a post `hasOne` user.
- All 4 relations can be declared.

These relations can be declared in the `relations` option of the schema.

Here's how you'd implement the first scenario:

::: code-group

```ts [Post.schema.ts]
import { belongsToOne, defineSchema } from 'soukai-bis';
import { string, url } from 'zod';

export default defineSchema({
    fields: {
        title: string(),
        authorUrl: url().optional(),
    },
    relations: {
        author: belongsToOne('User', 'authorUrl'),
    },
});
```

```ts [User.schema.ts]
import { defineSchema, hasMany } from 'soukai-bis';
import { string } from 'zod';

export default defineSchema({
    fields: {
        name: string(),
    },
    relations: {
        posts: hasMany('Post', 'authorUrl'),
    },
});
```

:::

The arguments for these helpers are the name of the related model and the foreign key name. Model names are resolved using the [booted models](./models.md#booting-models).

### Cascading deletes

By default, deleting a model leaves its related models untouched. If you want them to be deleted as well, you can use `.onDelete('cascade')` in the relation definition:

```ts
export default defineSchema({
    fields: {
        name: string(),
    },
    relations: {
        posts: hasMany('Post', 'authorUrl').onDelete('cascade'),
    },
});
```

With this definition, calling `user.delete()` will also delete the user's posts, loading them first if necessary. Cascades are followed through the relations of the deleted models as well, both in the same document and in other documents, and each deleted model emits its own `deleted` event.

::: warning
Models in other documents are deleted one document at a time, so a failure half-way through can leave some of them already deleted.
:::

## Usage

Once relations have been defined, related models can be accessed like a normal property. But they will be undefined until they are loaded explicitly using the `loadRelation` method.

For example, this is how you would use the definitions we explored with users and posts:

```ts
const user = await User.findOrFail('https://example.org/users/john#it');

// At this point, this will return undefined
console.log(user.posts);

const posts = await user.loadRelation('posts');

// Loaded models will be returned and also be accessible as a model property
console.log(posts);
console.log(user.posts);
```

The return type is inferred from the relation definition, so `posts` will be typed as `Post[]`. Relations with a single model, such as `belongsToOne` or `hasOne`, return the related model or `null` if it doesn't exist.

You can also check whether a relation has been loaded with `isRelationLoaded`, or load it only if necessary with `loadRelationIfUnloaded`. Both `loadRelation` and `loadRelationIfUnloaded` accept an optional `{ includeSoftDeleted: true }` option (note that `loadRelationIfUnloaded` ignores these options when the relation is already loaded).

### Relation instances

Similar to [magic attributes](./models.md#magic-attributes), relations also have magic properties to access the `Relation` instance:

```ts
const posts = await user.relatedPosts.load();

console.log(posts);
```

Relation methods come in **in-memory** and **persisted** variants. In-memory methods only update relation state and foreign keys, so changes are persisted the next time the models are saved; persisted methods save to the engine immediately:

| Action                  | In-memory                       | Persisted                     |
| ----------------------- | ------------------------------- | ----------------------------- |
| Link new model          | `attach(attrs)`                 | `create(attrs)`               |
| Link existing model     | `attach(model)`                 | `save(model)`                 |
| Unlink without deleting | `detach(...)`                   | `remove(...)`                 |
| Unlink & delete         | `detach(..., { delete: true })` | `delete(...)`                 |
| Clear all (multi-model) | `detachAll(...)`                | `removeAll()` / `deleteAll()` |

A few details to keep in mind:

- **Bulk operations:** On multi-model relations, `attach`, `save`, and `create` accept either a single item or an array, batching parent saves into a single write for `usingSameDocument()` and `belongsToMany` relations.
- **Clearing relations:** Multi-model relations provide dedicated `detachAll()`, `removeAll()`, and `deleteAll()` methods rather than clearing everything when called without arguments. On `contains` and `documentContainsMany`, `detach()` / `detachAll()` require `{ delete: true }` and `remove()` / `removeAll()` are unavailable. Attached `contains` models must also be saved on their own, not via the container.
- **Working with URLs:** Multi-model `detach()`, `remove()`, and `delete()` also accept resource URLs (or arrays of models/URLs) once the relation is loaded. On `belongsToOne` and `belongsToMany`, you can also manipulate foreign-key URLs directly without loading the relation using `associate()` and `disassociate()`.

Relation instances are also typed automatically from the schema, so `user.relatedPosts.create()` will return a `Post`. However, their parent will be typed using the schema model rather than your model class. If you need to access methods defined in your class through `relation.parent`, check out how to [type relation parents](../advanced/bag-of-tricks.md#typing-relation-parents).

### Loading from other containers

Relations that don't use the same document, such as the `hasMany` relation in our example, will load related models from the [default container](./models.md#containers) of the related model. If they are stored somewhere else, you can call `from()` on `hasMany` and `hasOne` relations with the name of a property holding the container url (which can be a field, or a getter):

```ts
import { defineSchema, hasMany } from 'soukai-bis';
import { string, url } from 'zod';

export default defineSchema({
    fields: {
        name: string(),
        postsContainerUrl: url().optional(),
    },
    relations: {
        posts: hasMany('Post', 'authorUrl').from('postsContainerUrl'),
    },
});
```

Related models will be loaded from that container, and new models created through the relation will be stored there as well. If the property is empty, the default container will be used instead.

## Using the same document

When working with RDF, it's common to store multiple resources in the same document. This can be configured calling `usingSameDocument()` during the definition.

When related models are stored in the same document, they'll be saved automatically when the parent model (the one who defines the relation) is saved. Also, the hash of those models will be a UUID instead of the one defined in their `rdfDefaultResourceHash` option.

For example, let's say that we want to model a Music Band with all their members, and we want to store all the RDF resources in the same document:

::: code-group

```ts [Band.schema.ts]
import { defineSchema, hasMany } from 'soukai-bis';
import { string } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'MusicGroup',
    fields: {
        name: string(),
    },
    relations: {
        members: hasMany('Person', 'bandUrl').usingSameDocument(),
    },
});
```

```ts [Person.schema.ts]
import { defineSchema } from 'soukai-bis';
import { string, url } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'Person',
    fields: {
        name: string(),
        bandUrl: url().rdfProperty('memberOf').optional(),
    },
});
```

:::

And here's an example using those models:

```ts
const acdc = await Band.findOrFail('https://example.org/bands/ac-dc#it');

// You can create the model yourself, and it'll be
// stored when the parent is saved.
acdc.relatedMembers.attach(new Person({ name: 'Bon Scott' }));

await acdc.save();

// Or you can use the create() method.
// Notice how we're not specifying the bandUrl in either scenario.
await acdc.relatedMembers.create({ name: 'Angus Young' });
```

### Autoloading

Models stored in the same document are autoloaded by default: when the parent model is read, the related models are instantiated from the same document without making any additional requests:

```ts
const acdc = await Band.findOrFail('https://example.org/bands/ac-dc#it');

console.log(acdc.isRelationLoaded('members'));
// console output: true

console.log(acdc.members?.length);
// console output: 2
```

This is enabled by default, but it means that every related model is instantiated each time the parent is read, even if you don't end up using them. For relations that can grow large or are rarely needed, you can disable it calling `autoload(false)` in the definition:

```ts
export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'MusicGroup',
    fields: {
        name: string(),
    },
    relations: {
        members: hasMany('Person', 'bandUrl').usingSameDocument().autoload(false),
    },
});
```

When autoloading is disabled, the relation has to be [loaded explicitly](#usage) like the ones stored in other documents, which will read the document again. This only affects how models are read: related models will still be stored in the same document, and saved together with the parent.

::: info
Some built-in relations disable autoloading. The `operations` and `tombstone` relations used to track the [history](../advanced/local-first.md#history-tracking) and [deletions](../advanced/local-first.md#deletions) of a model are stored in the same document, but they aren't loaded automatically.
:::

### documentContainsMany

There is also a `documentContainsMany` relation, which can be used to declare models that are stored in the same document without any foreign keys pointing to each other:

```ts
import { defineSchema, documentContainsMany } from 'soukai-bis';

export default defineSchema({
    rdfClass: 'TypeIndex',
    relations: {
        registrations: documentContainsMany('TypeRegistration'),
    },
});
```

## Container relations

There is a couple of relations that are helpful to work with containers: `contains` and `isContainedBy`.

Here's an example:

::: code-group

```ts [MoviesContainer.schema.ts]
import { contains, defineContainerSchema } from 'soukai-bis';

export default defineContainerSchema({
    relations: {
        movies: contains('Movie'),
    },
});
```

```ts [Movie.schema.ts]
import { defineSchema, isContainedBy } from 'soukai-bis';
import { string } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'Movie',
    fields: {
        title: string().rdfProperty('name'),
    },
    relations: {
        container: isContainedBy('MoviesContainer'),
    },
});
```

:::

These helpers don't take foreign keys because they rely on the `url` of the models and the `resourceUrls` field of containers.

```ts
const movies = await MoviesContainer.createAt('https://example.org/', { name: 'Movies' });

// The movie will be created in the "https://example.org/movies/" container.
await movies.relatedMovies.create({ title: 'Spirited Away' });
```

> [!NOTE]
> Under the hood, the `contains` relation reads all the documents in the container, which means that there could be more than one model per document.

### Container files

Besides documents, containers can also hold files, such as images, PDFs, or plain text. These are Solid resources that aren't RDF (see [Mental model](../solid-protocol/mental-model.md#mapping-solid-to-soukai)), so they don't have any models, but you can work with them through the containers that hold them:

```ts
const gallery = await Container.find('https://example.org/galleries/holidays/');

// Upload a file, and get its url.
const url = await gallery.uploadFile(image);

// Read the files in the container.
for (const file of gallery.files) {
    console.log(file.url, file.mimeType);

    const blob = await file.blob();
}

// Delete a file.
await gallery.deleteFile(url);
```

When uploading files, their name will be taken from the `slug` option, or the name of the `File` (falling back to a random id for plain `Blob` objects). If the name is already in use, a short random id will be appended to it, unless you pass `overwrite: true` to replace the existing file. The media type will be taken from the blob, but you can also set it with the `mimeType` option:

```ts
await gallery.uploadFile(blob, { slug: 'beach.png', mimeType: 'image/png' });
```

If you only have the url of a file (for example, stored in a model field), you can read it with the `readFile` and `readFileIfExists` helpers. The first one throws a `FileNotFoundError` if the file doesn't exist, and the second one returns `null`:

```ts
import { readFile, readFileIfExists } from 'soukai-bis';

const blob = await readFile(movie.posterUrl);
const maybeBlob = await readFileIfExists(movie.posterUrl);
```

When the default engine is a local engine, files that aren't [stored offline](../advanced/local-first.md#configuration) only keep their metadata locally, so their contents will be read from the [remote engine](./engines.md#remote-engine) instead.

## Polymorphic relations

A relation reads related models as the class it names. When that class has subclasses, you can use `.polymorphic()` to read each related model as the most specific of them that it matches instead:

```ts
// Message.schema.ts
export default defineSchema({
    rdfContext: 'https://example.org/',
    rdfClass: 'Message',
    fields: {
        text: string(),
    },
});

// Invitation.schema.ts
export default defineSchema(Message, {
    rdfClasses: ['https://example.org/Message', 'https://example.org/Invitation'],
    fields: {
        event: url(),
    },
});

// Delivery.schema.ts
export default defineSchema({
    fields: {
        messageUrl: url(),
    },
    relations: {
        message: belongsToOne('Message', 'messageUrl').polymorphic(),
    },
});
```

With this definition, `delivery.message` is an `Invitation` when the resource has the `Invitation` class, and a `Message` otherwise.

Related models are found as usual, by the classes of the related model. Then, each one is read as the booted subclass that matches it best:

- Only subclasses that declare their own RDF classes are considered. A subclass that only adds fields or relations can't be told apart from its parent.
- Deeper subclasses win, and then those with more RDF classes.
- If several subclasses match equally, the one booted first wins.

The relation is still typed with the class it names, so you can use `instanceof` to tell the subclasses apart:

```ts
if (delivery.message instanceof Invitation) {
    console.log(delivery.message.event);
}
```
