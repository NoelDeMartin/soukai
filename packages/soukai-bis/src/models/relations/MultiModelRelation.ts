import { arrayUnique, isTruthy, tap } from '@noeldemartin/utils';
import type { Nullable } from '@noeldemartin/utils';
import { emitModelInstanceEvent } from 'soukai-bis/models/events';
import { canonicalModel } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';

import Relation from './Relation';
import type { AttachOptions, DetachOptions, RelationLoadOptions } from './Relation';
import { CLASS_MARKER, MODELS_IN_OTHER_DOCUMENT_IDS, MODELS_IN_SAME_DOCUMENT, NEW_MODELS } from './utils/internals';
import type { GetRelatedModelInput, RelatedModelReferences } from './utils/types';

export default abstract class MultiModelRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
    ForeignKeyName extends keyof GetModelInput<RelatedClass> = keyof GetModelInput<RelatedClass>,
    DetachArgs extends [options?: DetachOptions] = [options?: DetachOptions],
> extends Relation<Parent, Related, RelatedClass, ForeignKeyName> {
    public static [CLASS_MARKER] = ['MultiModelRelation'];

    declare public [NEW_MODELS]?: Related[];
    declare public [MODELS_IN_SAME_DOCUMENT]?: Related[];
    declare public [MODELS_IN_OTHER_DOCUMENT_IDS]?: string[];

    public get related(): Nullable<Related[]> {
        return this._related as Nullable<Related[]>;
    }

    public set related(related: Nullable<Related[]>) {
        this._related = related && related.map(canonicalModel);

        for (const model of this._related ?? []) {
            this.setInverseRelations(model);
        }
    }

    public unload(): void {
        super.unload();

        delete this[NEW_MODELS];
        delete this[MODELS_IN_SAME_DOCUMENT];
        delete this[MODELS_IN_OTHER_DOCUMENT_IDS];
    }

    public attach(model: Related, options?: AttachOptions): Related;
    public attach(attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>, options?: AttachOptions): Related;
    public attach(
        models: (Related | GetRelatedModelInput<RelatedClass, ForeignKeyName>)[],
        options?: AttachOptions,
    ): Related[];

    public attach(
        modelOrAttributes:
            | Related
            | GetRelatedModelInput<RelatedClass, ForeignKeyName>
            | (Related | GetRelatedModelInput<RelatedClass, ForeignKeyName>)[],
        options?: AttachOptions,
    ): Related | Related[] {
        if (Array.isArray(modelOrAttributes)) {
            return modelOrAttributes.map((item) => this.attachModel(item, options));
        }

        return this.attachModel(modelOrAttributes, options);
    }

    public save(model: Related): Promise<Related>;
    public save(models: Related[]): Promise<Related[]>;
    public async save(modelOrModels: Related | Related[]): Promise<Related | Related[]> {
        const models = Array.isArray(modelOrModels) ? modelOrModels : [modelOrModels];

        if (!this.remainsUnloadedAfterAttach()) {
            this.assertLoaded('save');
        }

        if (models.length === 0) {
            return [];
        }

        const now = new Date();

        for (const model of models) {
            this.attachModel(model);
        }

        if (!this.usingSameDocument) {
            for (const model of models) {
                await model.save({ containerUrl: this.resolveRelatedContainerUrl(), date: now });

                this.setForeignAttributes(model);
            }
        }

        if (this.parent.exists()) {
            await this.parent.save({ date: now });
        }

        return Array.isArray(modelOrModels) ? models : models[0]!;
    }

    public create(attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>): Promise<Related>;
    public create(attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>[]): Promise<Related[]>;
    public async create(
        attributes:
            | GetRelatedModelInput<RelatedClass, ForeignKeyName>
            | GetRelatedModelInput<RelatedClass, ForeignKeyName>[],
    ): Promise<Related | Related[]> {
        if (Array.isArray(attributes)) {
            return this.save(this.attach(attributes));
        }

        return this.save(this.attach(attributes));
    }

    public detach(related: RelatedModelReferences<Related>, ...[options]: DetachArgs): Related[] {
        this.assertLoaded('detach');

        return this.detachResolvedModels(this.resolveRelatedModels(related), options);
    }

    public detachAll(...args: DetachArgs): Related[] {
        this.assertLoaded('detachAll');

        return this.detach(this.related, ...args);
    }

    public async delete(related: RelatedModelReferences<Related>): Promise<void> {
        this.assertLoaded('delete');

        const relatedModels = this.resolveRelatedModels(related);

        if (relatedModels.length === 0) {
            return;
        }

        const softDeletedModels = relatedModels.filter((model) => this.softDeletes(model));
        const deletedModels = relatedModels.filter((model) => !softDeletedModels.includes(model));

        this.validateClearForeignAttributes(deletedModels, { delete: true });

        await this.softDeleteModels(softDeletedModels);

        if (deletedModels.length === 0) {
            await emitModelInstanceEvent(this.parent, 'updated');

            return;
        }

        await this.deleteDetachedModels(this.detachResolvedModels(deletedModels, { delete: true }));
    }

    public async deleteAll(): Promise<void> {
        this.assertLoaded('deleteAll');

        await this.delete(this.related);
    }

    public isEmpty(): boolean | null {
        if (!this.documentModelsLoaded && this.parent.exists()) {
            return null;
        }

        const modelsCount =
            (this[MODELS_IN_SAME_DOCUMENT]?.length ?? 0) +
            (this[MODELS_IN_OTHER_DOCUMENT_IDS]?.length ?? 0) +
            (this[NEW_MODELS]?.length ?? 0) +
            (this.related?.length ?? 0);

        return modelsCount === 0;
    }

    public isRelated(related: Related): boolean {
        return !!this.related?.includes(canonicalModel(related));
    }

    public addRelated(related: Related): void {
        if (this.isRelated(related)) {
            return;
        }

        const model = canonicalModel(related);

        this.related = (this.related ?? []).concat(model);

        if (!model.exists()) {
            this[NEW_MODELS] = (this[NEW_MODELS] ?? []).concat([model]);
        }
    }

    public abstract load(options?: RelationLoadOptions): Promise<Related[]>;

    protected assertLoaded(method: string): asserts this is { related: Related[] } {
        super.assertLoaded(method);
    }

    protected initializeEmptyRelation(): void {
        this.related = [];
    }

    protected attachModel(
        modelOrAttributes: Related | GetRelatedModelInput<RelatedClass, ForeignKeyName>,
        options?: AttachOptions,
    ): Related {
        return tap(this.resolveModel(modelOrAttributes), (model) => {
            const remainsUnloaded = this.remainsUnloadedAfterAttach();

            if (!remainsUnloaded) {
                this.assertLoaded('attach');
            }

            if (this.isRelated(model)) {
                return;
            }

            if (options?.mintUrl) {
                this.mintRelatedUrl(model);
            }

            if (remainsUnloaded) {
                this.trackPendingModel(model);
            } else {
                this.addRelated(model);
            }

            this.forgetDetachedModel(model);
            this.setInverseRelations(model);
            this.setForeignAttributes(model);
        });
    }

    protected trackPendingModel(_: Related): void {
        // nothing to do here, only relations storing foreign keys in the parent need to track pending models.
    }

    protected resolveRelatedModels(related: RelatedModelReferences<Related>): Related[] {
        const items = Array.isArray(related) ? related : [related];
        const models = items.map((item) => {
            if (typeof item === 'string') {
                return this.related?.find((model) => model.url === item);
            }

            return this.isRelated(item) ? canonicalModel(item) : null;
        });

        return arrayUnique(models.filter(isTruthy));
    }

    protected setLoadedModels(loadedModels: Related[], extraDrafts: Related[] = []): Related[] {
        const isLoaded = (model: Related) =>
            loadedModels.some((loaded) => loaded === model || (model.url && loaded.url === model.url));
        const draftModels = arrayUnique([...extraDrafts, ...(this[NEW_MODELS] ?? [])]).filter(
            (model) => !model.exists() && !isLoaded(model),
        );

        delete this[NEW_MODELS];
        this.related = loadedModels;

        for (const model of draftModels) {
            this.addRelated(model);
        }

        return this.related;
    }

    protected detachResolvedModels(models: Related[], options: DetachOptions = {}): Related[] {
        this.validateClearForeignAttributes(models, options);

        const detachedModels = this.forgetRelated(models);

        for (const model of detachedModels) {
            this.detachModel(model, options);
        }

        return detachedModels;
    }

    protected async softDeleteModels(models: Related[]): Promise<void> {
        for (const model of models) {
            await model.softDelete();

            this.forgetRelated(model);
        }
    }

    protected forgetRelated(related: Related | Related[]): Related[] {
        const forgottenModels = (Array.isArray(related) ? related : [related])
            .filter((model) => this.isRelated(model))
            .map(canonicalModel);

        if (forgottenModels.length === 0) {
            return [];
        }

        const forgottenUrls = forgottenModels.map((model) => model.url);
        const isForgotten = (model: Related) => forgottenModels.includes(model);

        this.related = this.related?.filter((model) => !isForgotten(model)) ?? null;
        this[NEW_MODELS] = this[NEW_MODELS]?.filter((model) => !isForgotten(model));
        this[MODELS_IN_SAME_DOCUMENT] = this[MODELS_IN_SAME_DOCUMENT]?.filter((model) => !isForgotten(model));
        this[MODELS_IN_OTHER_DOCUMENT_IDS] = this[MODELS_IN_OTHER_DOCUMENT_IDS]?.filter(
            (url) => !forgottenUrls.includes(url),
        );

        return forgottenModels;
    }
}
