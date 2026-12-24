import { arrayFrom, arrayUnique, isTruthy, mixed, urlRoute } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import { emitModelInstanceEvent } from 'soukai-bis/models/events';
import { canonicalModel } from 'soukai-bis/models/internals/model';
import { getDocumentQuads } from 'soukai-bis/models/internals/rdf';
import type Model from 'soukai-bis/models/Model';
import type { ModelConstructor } from 'soukai-bis/models/types';

import BelongsToRelation from './BelongsToRelation';
import MultiModelRelation from './MultiModelRelation';
import type { DetachOptions, LoadFromDocumentRDFOptions, RelationLoadOptions } from './Relation';
import { validateForeignKeysRemoval } from './utils/foreign-keys';
import { MODELS_IN_OTHER_DOCUMENT_IDS, MODELS_IN_SAME_DOCUMENT } from './utils/internals';
import type { RelatedModelReferences } from './utils/types';

export default class BelongsToManyRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
> extends mixed(MultiModelRelation, [BelongsToRelation])<Parent, Related, RelatedClass> {
    private pendingModels: Related[] = [];

    public async load(options: RelationLoadOptions = {}): Promise<Related[]> {
        const loadedModels = await this.loadRelatedModels(options);
        const pendingModels = this.pendingModels;

        this.pendingModels = [];

        return this.setLoadedModels(loadedModels, pendingModels);
    }

    public unload(): void {
        super.unload();

        this.pendingModels = [];
    }

    public async loadFromDocumentRDF(quads: Quad[], options: LoadFromDocumentRDFOptions = {}): Promise<void> {
        const foreignKeys = this.getForeignKeys().map(String);
        const allRelated = await this.loadRelatedFromRDF(quads, options);
        const related = allRelated.filter((model) =>
            foreignKeys.includes(model.getAttribute(this.localKeyName) as string),
        );
        const relatedKeys = related.map((model) => model.getAttribute(this.localKeyName));

        this[MODELS_IN_SAME_DOCUMENT] = related;
        this[MODELS_IN_OTHER_DOCUMENT_IDS] = this.usingSameDocument
            ? []
            : foreignKeys.filter((key) => !relatedKeys.includes(key));
        this.documentModelsLoaded = true;

        if (this[MODELS_IN_OTHER_DOCUMENT_IDS].length === 0) {
            this.related = related;
        }
    }

    public isEmpty(): boolean {
        return this.pendingModels.length === 0 && this.getForeignKeys().length === 0;
    }

    public isRelated(related: Related): boolean {
        return super.isRelated(related) || this.isPending(related);
    }

    public associate(url: string | string[]): void {
        const foreignKeys = this.getForeignKeys();
        const newKeys = arrayFrom(url).filter((value) => !foreignKeys.includes(value));

        if (newKeys.length === 0) {
            return;
        }

        this.parent.setAttribute(this.requireForeignKeyName(), foreignKeys.concat(newKeys));
    }

    public disassociate(url: string | string[]): void {
        const urls = arrayFrom(url);
        const foreignKeys = this.getForeignKeys();
        const remainingKeys = foreignKeys.filter((key) => !urls.includes(String(key)));

        if (remainingKeys.length !== foreignKeys.length) {
            this.parent.setAttribute(this.requireForeignKeyName(), remainingKeys);
        }

        this.forgetModels(urls);
    }

    public forgetReplacedModels(previousAttributes: Record<string, unknown>): void {
        const foreignKeyName = this.requireForeignKeyName();
        const previousValue = previousAttributes[foreignKeyName];

        if (previousValue === this.parent.getAttribute(foreignKeyName)) {
            return;
        }

        const newModels = [...(this.related ?? []), ...this.pendingModels].filter((model) => !model.exists());
        const currentKeys = new Set([...this.getForeignKeys(), ...this.getLocalKeys(newModels)]);
        const previousKeys = arrayFrom(previousValue, { ignoreEmptyValues: true });
        const removedKeys = previousKeys.filter((key) => !currentKeys.has(key));

        removedKeys.length > 0 && this.forgetModels(removedKeys.map(String));
    }

    public detach(related: RelatedModelReferences<Related>, options: DetachOptions = {}): Related[] {
        const items = Array.isArray(related) ? related : [related];
        const pendingModels = items.filter((item): item is Related => typeof item !== 'string' && this.isPending(item));
        const hasOnlyPendingModels = items.length > 0 && pendingModels.length === items.length;

        if (!this.loaded && hasOnlyPendingModels) {
            return this.detachPending(pendingModels.map(canonicalModel), options);
        }

        this.assertLoaded('detach');

        const models = this.resolveRelatedModels(items);
        const associatedUrls = this.getAssociatedUrls(items);

        this.validateRemovedKeys([...this.getLocalKeys(models), ...associatedUrls]);

        const detachedModels = super.detach(models, options);

        if (!this.parent.isMarkedForDeletion()) {
            this.disassociate(associatedUrls);
        }

        return detachedModels;
    }

    public detachAll(options: DetachOptions = {}): Related[] {
        this.assertLoaded('detachAll');

        this.validateRemovedKeys(this.getForeignKeys());

        const detachedModels = super.detachAll(options);

        if (!this.parent.isMarkedForDeletion()) {
            this.disassociate(this.getForeignKeys().map(String));
        }

        return detachedModels;
    }

    public async remove(related: RelatedModelReferences<Related>): Promise<void> {
        this.assertLoaded('remove');

        await this.persistRemoval(() => this.detach(related));
    }

    public async removeAll(): Promise<void> {
        this.assertLoaded('removeAll');

        await this.persistRemoval(() => this.detachAll());
    }

    public async delete(related: RelatedModelReferences<Related>): Promise<void> {
        this.assertLoaded('delete');

        const items = Array.isArray(related) ? related : [related];
        const loadedModels = this.resolveRelatedModels(items);
        const { associatedModels, danglingUrls } = await this.resolveAssociatedUrlsForDelete(items, loadedModels);

        if (associatedModels.length === 0 && danglingUrls.length === 0) {
            await super.delete(loadedModels);

            return;
        }

        const allModels = [...loadedModels, ...associatedModels];
        const softDeletedModels = allModels.filter((model) => this.softDeletes(model));
        const deletedModels = allModels.filter((model) => !softDeletedModels.includes(model));

        const deletedLoadedModels = deletedModels.filter((model) => loadedModels.includes(model));
        const deletedAssociatedModels = deletedModels.filter((model) => !loadedModels.includes(model));

        this.validateRemovedKeys([...this.getLocalKeys(deletedModels), ...danglingUrls]);

        await this.softDeleteModels(softDeletedModels);

        this.detach(deletedLoadedModels, { delete: true });

        for (const model of deletedAssociatedModels) {
            this.detachModel(model, { delete: true });
        }

        if (!this.parent.isMarkedForDeletion()) {
            this.disassociate([...this.getLocalKeys(deletedAssociatedModels), ...danglingUrls]);
        }

        if (deletedModels.length === 0 && danglingUrls.length === 0) {
            await emitModelInstanceEvent(this.parent, 'updated');

            return;
        }

        await this.deleteDetachedModels(deletedModels);
    }

    public async deleteAll(): Promise<void> {
        this.assertLoaded('deleteAll');

        await this.delete([...this.related, ...this.getForeignKeys().map(String)]);
    }

    public setForeignAttributes(related: Related): void {
        const foreignKey = related.getAttribute(this.localKeyName);

        if (!foreignKey) {
            related.once('saved', () => {
                if (!this.isRelated(related)) {
                    return;
                }

                this.forgetPending([canonicalModel(related)]);
                this.setForeignAttributes(related);
            });

            return;
        }

        if (!related.exists()) {
            related.once('saved', () => this.forgetPending([canonicalModel(related)]));
        }

        this.associate(foreignKey as string);
    }

    public attachesWithoutLoading(): boolean {
        return !this.usingSameDocument;
    }

    protected trackPendingModel(model: Related): void {
        if (model.exists()) {
            return;
        }

        const canonical = canonicalModel(model);

        if (!this.pendingModels.includes(canonical)) {
            this.pendingModels.push(canonical);
        }
    }

    private forgetModels(urls: string[]): void {
        const isForgotten = (model: Related) => urls.includes(model.getAttribute(this.localKeyName) as string);
        const relatedModels = this.related?.filter(isForgotten) ?? [];
        const pendingModels = this.pendingModels.filter(isForgotten);

        this.forgetRelated(relatedModels);
        this.forgetPending(pendingModels);

        for (const model of [...relatedModels, ...pendingModels]) {
            this.clearInverseRelations(model);
        }

        this[MODELS_IN_OTHER_DOCUMENT_IDS] = this[MODELS_IN_OTHER_DOCUMENT_IDS]?.filter((id) => !urls.includes(id));
    }

    private getForeignKeys(): unknown[] {
        const foreignValue = this.parent.getAttribute(this.requireForeignKeyName());

        return arrayFrom(foreignValue, { ignoreEmptyValues: true });
    }

    private getLocalKeys(models: Related[]): string[] {
        return models.map((model) => model.getAttribute(this.localKeyName)).filter(isTruthy) as string[];
    }

    private getAssociatedUrls(items: (Related | string)[]): string[] {
        const foreignKeys = this.getForeignKeys();

        return arrayUnique(
            items.filter((item): item is string => typeof item === 'string' && foreignKeys.includes(item)),
        );
    }

    private validateRemovedKeys(removedKeys: unknown[]): void {
        if (removedKeys.length === 0 || this.parent.isMarkedForDeletion()) {
            return;
        }

        validateForeignKeysRemoval(this.parent, this.requireForeignKeyName(), removedKeys);
    }

    private isPending(model: Related): boolean {
        return this.pendingModels.includes(canonicalModel(model));
    }

    private forgetPending(models: Related[]): void {
        this.pendingModels = this.pendingModels.filter((model) => !models.includes(model));
    }

    private detachPending(models: Related[], options: DetachOptions): Related[] {
        this.validateClearForeignAttributes(models, options);
        this.forgetPending(models);

        for (const model of models) {
            this.detachModel(model, options);
        }

        return models;
    }

    private async persistRemoval(detachModels: () => Related[]): Promise<void> {
        const initialForeignKeysCount = this.getForeignKeys().length;
        const detachedModels = detachModels();
        const hasChanges = detachedModels.length > 0 || this.getForeignKeys().length !== initialForeignKeysCount;

        if (!hasChanges || !this.parent.exists()) {
            return;
        }

        await this.parent.save();
    }

    private async resolveAssociatedUrlsForDelete(
        items: (Related | string)[],
        loadedModels: Related[],
    ): Promise<{ associatedModels: Related[]; danglingUrls: string[] }> {
        const loadedUrls = new Set(loadedModels.map((model) => model.url).filter(isTruthy));
        const associatedUrls = this.getAssociatedUrls(items).filter((url) => !loadedUrls.has(url));

        if (associatedUrls.length === 0) {
            return { associatedModels: [], danglingUrls: [] };
        }

        const foundModels = await this.loadRelatedModelsByUrls(associatedUrls, { includeSoftDeleted: true });
        const foundUrls = new Set(foundModels.map((model) => model.url).filter(isTruthy));

        return {
            associatedModels: foundModels.filter((model) => !model.isSoftDeleted()),
            danglingUrls: associatedUrls.filter((url) => !foundUrls.has(url)),
        };
    }

    private async loadRelatedModels(options: RelationLoadOptions): Promise<Related[]> {
        return this.loadRelatedModelsByUrls(this.getForeignKeys().map(String), options);
    }

    private async loadRelatedModelsByUrls(urls: string[], options: RelationLoadOptions = {}): Promise<Related[]> {
        if (urls.length === 0) {
            return [];
        }

        const engine = this.relatedClass.requireEngine();
        const documentUrls = urls.map(urlRoute);
        const documents = await engine.readDocuments({ urls: documentUrls });
        const modelsCache = this.getDocumentModelsCache();
        const models = await Promise.all(
            urls.map(async (url) => {
                const document = documents[urlRoute(url)];

                return (
                    document &&
                    this.findRelatedFromRDF(getDocumentQuads(document), url, {
                        modelsCache,
                        includeSoftDeleted: options.includeSoftDeleted,
                    })
                );
            }),
        );

        return models.filter(isTruthy);
    }
}
