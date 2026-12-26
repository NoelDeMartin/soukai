# Upgrade Guide

::: warning TODO
Write this page. Some breaking changes to cover:

- Properties not declared in the schema are no longer treated as attributes (they behave like normal class properties), and magic properties (relations, computed attributes, timestamps) are read-only.
- Properties assigned in `initialize` must use `declare` without a default value, and the second argument of `initialize` is now an options object instead of the `exists` boolean.
- The `LocalStorageEngine`, `FakeEngine`, and `LogEngine` engines have been removed.
- Filters are no longer supported for retrieving models (field filters, `$contains`, and `$or`), you'll need to filter the results yourself after calling `all()`.
- The `authorizations` relation in Solid models has been removed. Use `fetchPermissions` instead, and read authorizations using `requireWACAuthorizations` (or `requireACPAccessControlResources` for ACP). `isPublic` and `isPrivate` are now methods instead of getters, and they require calling `fetchPermissions` first (`fetchPublicPermissions` has been removed, `fetchPublicPermissionsIfMissing` has been replaced by `fetchPermissionsIfMissing`, and passive `WAC-Allow` tracking via `trackPublicPermissions()` / `PermissionsTracker` has been removed).
- Relations no longer infer foreign key names from model names, so the foreign key must always be declared. Local keys are no longer supported either, related models are always matched using their `url`.
- Attribute getter and setter methods (such as `getNicknameAttribute()` and `setNicknameAttribute(value)`) have been removed. Use native JavaScript getters and setters instead (see [Attribute getters and setters](../core-concepts/models.md#attribute-getters-and-setters)), keeping in mind that these can't override reading or writing real attributes.
- Model configuration that used to be declared with static properties is now declared in the schema. For example, `static timestamps = [TimestampField.CreatedAt]` becomes `timestamps: [TimestampFields.CreatedAt]`, and `static mintsUrls = false` becomes `mintsUrls: false`.
- Field definitions no longer support `get`, `set`, `serialize`, `deserialize`, `alias`, and `cast` options. Use native JavaScript getters and setters instead of `get`, `set`, and `alias`, and [`rdfCast()`](../advanced/interoperability.md#custom-casts) or Zod schemas/transforms instead of `serialize`, `deserialize`, and `cast`. Keep in mind that `rdfCast()` works with RDF values, and that array fields receive the entire array. If you were using `deserialize` to validate or normalize values (for example, discarding unknown values), you can use Zod methods such as `.catch()`, `z.preprocess()`, or `.transform()` instead; though these also run when attributes are set, not only when they're read.
- Array fields are still read as `[]` when they're missing in RDF (unless they're optional or have a default value), and duplicates are still removed; but attributes set from code are no longer coerced. Setting a single value instead of an array, or `undefined` in a required array, now fails validation.
- `FieldType.Object` (nested object fields) and dot-notation attribute access (such as `hasAttribute('a.b')` and `getAttributeValue('a.b')`) have been removed.
- Models no longer have their own engines, so `Model.setEngine()`, `withEngine()`, and `withCollection()` have been removed. Instead, there is a single global engine configured with `setEngine()`, and you can use `runWithEngine()` to run some code using a different one.
- The `ProxyEngine` has also been removed, as well as the `ClosesConnections` interface.
- The `SolidEngine` no longer caches documents, so the `cachesDocuments` and `persistentCache` options have been removed along with the `DocumentsCache` util. Its only options now are `fetch` and `concurrency`.
- The `$overwrite` engine update operator and `SolidClient.overwriteDocument()` have been removed. For direct Solid document edits, use `updateSolidDocument()` with a `SparqlUpdate` from `@noeldemartin/solid-utils` to delete existing triples and insert their replacements. For model changes, use the model's `save()` or `delete()` methods.
- The `SolidEngine` listeners (`onDocumentCreated`, `onDocumentRead`, `onDocumentUpdated`, and `onDocumentDeleted`) have been removed. Use [model events](../advanced/observability.md) instead.
- Experimental ActivityPods support has been removed, along with `setExperimentalFlags()`.
- The webpack helpers have been removed; only the Vite helpers `getModelsFromViteGlob()` and `bootModelsFromViteGlob()` are available (with `bootModelsFromViteGlob()` now accepting an options object as its second argument instead of an `ignoreSuffixes` array).
- `SolidModel.at()` and `SolidModel.from()` have been removed. Use the `from` option instead, for example `Task.at(containerUrl).all()` becomes `Task.all({ from: containerUrl })`.
- Primary keys are no longer configurable (`primaryKey` and `ModelKey` have been removed), all models are identified by their `url`.
- Relation delete strategies are now declared in the schema, using `.onDelete('cascade')` in the relation definition (see [Relations](../core-concepts/relations.md)).
- The `documents` relation in `SolidContainer` has been replaced by the `resources` relation in `Container`.
- `useSoftDeletes()` must now be called on each model instead of globally on `SolidModel`, and only models with history and timestamps can be soft deleted. Soft deletes also create a `crdt:DeleteOperation` now, so they are merged properly on sync. Existing soft deleted models will continue working without changes.
- Some core models and helpers have been renamed: `SolidModel` is now `Model`, `SolidContainer` is now `Container`, `SolidDocument` and `SolidResource` are now `Resource`, `SolidTypeIndex` is now `TypeIndex`, `SolidTypeRegistration` is now `TypeRegistration`, `SolidACLAuthorization` is now `ACLAuthorization`, and `bootSolidModels()` is now `bootCoreModels()`.
- Some model methods have been removed: `Model.first()`, `clone()`, `wasRecentlyCreated()`, and `wasRecentlyDeleted()`.
- `withoutTimestamps()` (static and instance) and `withoutTrackingHistory()` have been replaced by `runWithChangeTrackingDisabled()`, which disables both automatic timestamp updates and CRDT history tracking across all models modified inside the callback (using the configured `AsyncContextManager`).
- `newFromJsonLD()` and `createFromJsonLD()` have been replaced by the fluent `fromRDF()`, `fromTurtle()`, `fromJsonLD()`, and `fromDocument()` builders (with `.find()`, `.all()`, `.newInstance()`, `.newInstances()`, `.create()`, and `.createMany()`).
- `toJsonLD()` is now asynchronous and returns an `@graph`. Use the `framed: true` option to get a tree with embedded relations, like before. The `ids` option belongs to `toJsonLD()`. Use `timestamps` and `history` with any of the three RDF export methods. See [Converting to and from RDF](../advanced/bag-of-tricks.md#converting-to-and-from-rdf).
- `createInDocument()` and `saveInDocument()` have been removed. Use `mintUrl({ documentUrl, resourceHash })` followed by `save()` instead.
- `getMalformedDocumentAttributes()` has been renamed to `getMalformedAttributes()` (returning an array of field names, along with `hasMalformedAttributes()`). `fixMalformedAttributes()` still marks them dirty for saving, and local-first apps can enable automatic fixing during sync via `fixMalformedAttributes: true` on `Sync.boot()` or per model.
- `SolidModel.synchronize(a, b)` has been removed. Use [local-first synchronization](../advanced/local-first.md) (`Sync` / `SyncJob`) for syncing models across engines, or `model.syncOperations()` to reconcile CRDT operations within a single document.
- History and tombstones can no longer be enabled or disabled at runtime, they're always configured in the schema (`history` and `tombstone`). `enableHistory()` and `disableHistory()` have been removed, use `runWithChangeTrackingDisabled()` to make changes without tracking history. `enableTombstone()` and `disableTombstone()` have also been removed, use `runWithTombstonesDisabled()` to delete models without leaving tombstones.
- `rebuildAttributesFromHistory()` has been removed. Models' attributes are read from the document, and you can call `model.syncOperations()` to reconcile them with CRDT operations.
- `getHistoryHash()` has been removed. If you need to compare histories, you can use the urls of the operations (`model.operations`).
- `ignoreRdfPropertyHistory()` has been removed. `ldp:contains` is now excluded from CRDT history automatically.
- Some relation methods have been removed: `clone()`, `enable()`, and `disable()` (use `autoload(false)` in the schema or `runWithChangeTrackingDisabled()` / `runWithTombstonesDisabled()` instead).
- `HasOneRelation.remove()` (and `remove()` across `belongsToOne`, `belongsToMany`, `hasOne`, and `hasMany`) now detaches and saves without deleting the related model; use `delete()` to delete it instead. On multi-model relations, clearing all related models uses dedicated `detachAll()`, `removeAll()`, and `deleteAll()` methods, and `BelongsToManyRelation.disassociate()` requires a URL (or array of URLs) argument.
- Some error classes have been removed: `IncompleteDocument` (missing required attributes now fail Zod validation with `InvalidAttributesError`), `ResourceNotFound` (`Model.find()` and `Model.fromDocument().find()` now return `null` when a resource is not found in a document), and `InvalidModelAttributes` (replaced by `InvalidAttributesError` for model-level validation and `InvalidAttributeError` for single-field validation).
- Error classes now consistently end with `Error`: `DocumentAlreadyExists` is now `DocumentAlreadyExistsError`, `DocumentNotFound` is now `DocumentNotFoundError`, and `InvalidModelDefinition` is now `InvalidModelDefinitionError`.
- Recursive container deletion (and ignoring 404s on `deleteDocument()`) and the NSS 5xx container creation fallback (`PUT` to `POST` with `Slug`) have been removed from `SolidEngine`.
- `rdfsClassesAliases` and `SolidModel.aliasRdfPrefixes()` / `resetRdfAliases()` / `replaceRdfPrefixes()` have been removed. Use global `setRDFPrefixAliases()` / `replaceRDFPrefixes()` (and `anyOf()` in `rdfClasses`) instead.
- `IndexedDBEngine` no longer accepts a custom database name in its constructor; it uses the global namespace configured with `setNamespace()`.
:::

::: warning TODO (Functionality not yet migrated / to look into)
- Exposing WAC ACL URL metadata (`aclUrl`, `effectiveACLUrl`, `isDocumentACL()`) in `ModelPermissions`.
- Core model fields and capabilities:
    - `Container`: `description`, `createdAt`, and `updatedAt` fields, accepting an array of model classes in `register()`, and the `(baseModel, definition)` overload on `defineContainerSchema()`.
    - `Resource`: `types` (`rdf:type`) field.
    - `Model`: `deletedAt` magic getter, `isDirty('createdAt' | 'updatedAt')` checking `metadata`, and `id` aliasing `url`.
- Concurrency and re-entrancy guards (`Model.exclusive()`, `SolidModel.update()` semaphore, and event listener re-entrancy guard).
:::
