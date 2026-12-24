import { arrayFrom, arrayUnique, isTruthy, required, tap, uuid } from '@noeldemartin/utils';
import type { Constructor, Nullable } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import InvalidModelDefinitionError from 'soukai-bis/errors/InvalidModelDefinitionError';
import RelationNotLoadedError from 'soukai-bis/errors/RelationNotLoadedError';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { cascadeDeletes, deleteModels, markForDeletion } from 'soukai-bis/models/concerns/deletes';
import { findMatchingRDFResourceUrls, isUsingSameDocument } from 'soukai-bis/models/concerns/rdf';
import { emitModelInstanceEvent } from 'soukai-bis/models/events';
import { getSchema } from 'soukai-bis/models/internals/model';
import { getDocumentQuads } from 'soukai-bis/models/internals/rdf';
import { findInDocument, loadAllFromDocuments } from 'soukai-bis/models/internals/reading';
import type Model from 'soukai-bis/models/Model';
import type { FindFromRDFOptions } from 'soukai-bis/models/ModelBuilder';
import type { Schema } from 'soukai-bis/models/schema';
import type { GetModelInput, ModelConstructor, ModelsCache } from 'soukai-bis/models/types';
import { buildModelsCache, isModelClass, isModelClassOrSubclass } from 'soukai-bis/models/utils';

import { isMultiModelRelation, isSingleModelRelation } from './utils/helpers';
import {
    DETACHED_MODELS,
    MODELS_IN_SAME_DOCUMENT,
    MODEL_IN_SAME_DOCUMENT,
    NEW_MODEL,
    NEW_MODELS,
} from './utils/internals';
import { resolvePolymorphicClass } from './utils/polymorphism';
import type { OnDeleteAction } from './utils/schema';
import type { GetRelatedModelInput, RelationConstructor } from './utils/types';

export interface AttachOptions {
    mintUrl?: boolean;
}

export interface RelationOptions {
    name?: string;
    foreignKeyName?: string;
    localKeyName?: string;
    usingSameDocument?: boolean;
    from?: string;
    onDelete?: OnDeleteAction | null;
    polymorphic?: boolean;
}

export interface RelationLoadOptions {
    includeSoftDeleted?: boolean;
}

export interface LoadFromDocumentRDFOptions extends RelationLoadOptions {
    modelsCache?: ModelsCache;
}

export interface DetachOptions {
    delete?: boolean;
}

export default abstract class Relation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
    ForeignKeyName extends keyof GetModelInput<RelatedClass> = keyof GetModelInput<RelatedClass>,
> {
    public static inverseHasRelationClasses: Constructor<Relation>[] = [];
    public static inverseBelongsToRelationClasses: Constructor<Relation>[] = [];

    public static newInstance<T extends Relation>(
        this: RelationConstructor<T>,
        parent: Model,
        relatedClass: ModelConstructor,
        options?: RelationOptions,
    ): T {
        // oxlint-disable-next-line typescript/no-explicit-any
        return new (this as any)(parent, relatedClass, options);
    }

    public static validateRelatedClass(parentClass: ModelConstructor, relatedClass: unknown): void {
        if (isModelClass(relatedClass)) {
            return;
        }

        throw new InvalidModelDefinitionError(
            `Relation for model ${parentClass.modelName} is not defined correctly, ` +
                'related value is not a model class.',
        );
    }

    public static(): RelationConstructor {
        return this.constructor as RelationConstructor;
    }

    declare public [DETACHED_MODELS]?: Related[];

    public name: string | null;
    public parent: Parent;
    public relatedClass: RelatedClass;
    public foreignKeyName: string | null;
    public localKeyName: string;
    public usingSameDocument: boolean = false;
    public polymorphic: boolean = false;
    public relatedContainerUrlProperty: string | null = null;
    public onDelete: OnDeleteAction | null = null;
    public documentModelsLoaded: boolean = false;
    protected _related: Nullable<Related | Related[]> = undefined;
    private inverseRelationNames = new WeakMap<Schema, string[]>();

    public constructor(parent: Parent, relatedClass: RelatedClass, options: RelationOptions = {}) {
        this.name = options.name ?? null;
        this.parent = parent;
        this.relatedClass = relatedClass;
        this.foreignKeyName = this.requiresForeignKey()
            ? required(
                  options.foreignKeyName,
                  `foreignKeyName missing from relation in ${parent.static().modelName} for ${relatedClass.modelName}.`,
              )
            : (options.foreignKeyName ?? null);
        this.localKeyName = options.localKeyName ?? 'url';
        this.usingSameDocument = options.usingSameDocument ?? false;
        this.polymorphic = options.polymorphic ?? false;
        this.relatedContainerUrlProperty = options.from ?? null;
        this.onDelete = options.onDelete ?? null;
    }

    public get related(): Nullable<Related | Related[]> {
        return this._related;
    }

    public set related(related: Nullable<Related | Related[]>) {
        this._related = related;
    }

    public get loaded(): boolean {
        return this.related !== undefined;
    }

    public getLoadedModels(): Related[] {
        return this.related ? (arrayFrom(this.related) as Related[]) : [];
    }

    public resolveRelatedContainerUrl(): string | null {
        const property = this.relatedContainerUrlProperty;

        if (!property) {
            return null;
        }

        const parentFields = getSchema(this.parent.static()).fields.def.shape;

        if (!(property in parentFields) && !(property in this.parent)) {
            throw new SoukaiError(
                `The '${property}' property used to resolve the related container url doesn't exist in the ` +
                    `${this.parent.static().modelName} model.`,
            );
        }

        const containerUrl = (this.parent as unknown as Record<string, unknown>)[property];

        return typeof containerUrl === 'string' ? containerUrl : null;
    }

    public async loadAllRelatedModels(options: RelationLoadOptions = {}): Promise<Related[]> {
        const containerUrl = this.resolveRelatedContainerUrl();

        if (this.polymorphic) {
            return this.loadAllPolymorphicModels(containerUrl ?? this.relatedClass.defaultContainerUrl, options);
        }

        return containerUrl
            ? this.relatedClass.all({ from: containerUrl, includeSoftDeleted: options.includeSoftDeleted })
            : this.relatedClass.all({ includeSoftDeleted: options.includeSoftDeleted });
    }

    protected async loadRelatedFromRDF(quads: Quad[], options: FindFromRDFOptions = {}): Promise<Related[]> {
        if (!this.polymorphic) {
            return this.relatedClass.fromRDF(quads).all(options);
        }

        const modelsCache = options.modelsCache ?? new Map();
        const urls = findMatchingRDFResourceUrls(this.relatedClass, quads, options);
        const models = await Promise.all(
            urls.map((url) => this.findRelatedFromRDF(quads, url, { ...options, modelsCache })),
        );

        return models.filter(isTruthy);
    }

    protected async findRelatedFromRDF(
        quads: Quad[],
        url: string,
        options: FindFromRDFOptions = {},
    ): Promise<Related | null> {
        const relatedClass = this.polymorphic
            ? resolvePolymorphicClass(this.relatedClass, quads, url)
            : this.relatedClass;

        return relatedClass.fromRDF(quads).find(url, options);
    }

    protected async findRelatedByUrl(url: string, options: FindFromRDFOptions = {}): Promise<Related | null> {
        if (!this.polymorphic) {
            return this.relatedClass.find(url, options);
        }

        return findInDocument(this.relatedClass.requireEngine(), url, (document) =>
            this.findRelatedFromRDF(getDocumentQuads(document), url, options),
        );
    }

    private async loadAllPolymorphicModels(containerUrl: string, options: RelationLoadOptions): Promise<Related[]> {
        return loadAllFromDocuments(this.relatedClass.requireEngine(), { containerUrl }, (document) =>
            this.loadRelatedFromRDF(getDocumentQuads(document), { includeSoftDeleted: options.includeSoftDeleted }),
        );
    }

    public requireForeignKeyName(): string {
        return required(this.foreignKeyName);
    }

    public attachesWithoutLoading(): boolean {
        return false;
    }

    public unload(): void {
        this.related = undefined;
        this.documentModelsLoaded = false;
    }

    public forgetReplacedModels(_: Record<string, unknown>): void {
        // nothing to do here, only relations storing foreign keys in the parent can have their models replaced.
    }

    public async save(model: Related): Promise<Related> {
        if (!this.remainsUnloadedAfterAttach() && !this.canAttachWhileUnloaded(model)) {
            this.assertLoaded('save');
        }

        const now = new Date();

        this.attach(model);

        if (!this.usingSameDocument) {
            await model.save({ containerUrl: this.resolveRelatedContainerUrl(), date: now });

            this.setForeignAttributes(model);
        }

        if (this.parent.exists()) {
            await this.parent.save({ date: now });
        }

        return model;
    }

    public async create(attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>): Promise<Related> {
        return tap(this.attach(attributes), (model) => this.save(model));
    }

    public abstract load(options?: RelationLoadOptions): Promise<Related | Related[] | null>;
    public abstract loadFromDocumentRDF(quads: Quad[], options?: LoadFromDocumentRDFOptions): Promise<void>;
    public abstract setForeignAttributes(related: Related): void;
    public abstract clearForeignAttributes(related: Related, options?: DetachOptions): void;
    public abstract isEmpty(): boolean | null;
    public abstract attach(model: Related, options?: AttachOptions): Related;
    public abstract attach(
        attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>,
        options?: AttachOptions,
    ): Related;

    public abstract isRelated(model: Related): boolean;

    public abstract addForeignAttributes<T extends GetRelatedModelInput<RelatedClass, ForeignKeyName>>(
        attributes: T,
    ): T;

    protected abstract initializeEmptyRelation(): void;

    protected getDocumentModelsCache(): ModelsCache {
        return buildModelsCache(this.parent.getDocumentModels());
    }

    protected requiresForeignKey(): boolean {
        return true;
    }

    protected canAttachWhileUnloaded(_: Related): boolean {
        return false;
    }

    protected validateClearForeignAttributes(_: Related[], __?: DetachOptions): void {
        // nothing to do here, only relations with foreign keys need validation.
    }

    protected remainsUnloadedAfterAttach(): boolean {
        return !this.loaded && this.parent.exists() && !this.isEmpty() && this.attachesWithoutLoading();
    }

    protected assertLoaded(method: string): void {
        if (this.loaded) {
            return;
        }

        if (!this.parent.exists() || this.isEmpty()) {
            this.initializeEmptyRelation();

            return;
        }

        throw new RelationNotLoadedError(
            this.parent,
            this.name ?? this.relatedClass.modelName,
            `The "${method}" method can't be called before loading the relationship`,
        );
    }

    protected resolveModel(modelOrAttributes: Related | GetRelatedModelInput<RelatedClass, ForeignKeyName>): Related {
        return modelOrAttributes instanceof this.relatedClass
            ? (modelOrAttributes as Related)
            : this.relatedClass.newInstance(this.addForeignAttributes(modelOrAttributes));
    }

    protected mintRelatedUrl(model: Related): void {
        model.mintUrl(
            this.usingSameDocument
                ? {
                      documentUrl: this.parent.getDocumentUrl() ?? undefined,
                      resourceHash: uuid(),
                  }
                : { containerUrl: this.resolveRelatedContainerUrl() ?? this.parent.url },
        );
    }

    protected detachModel(model: Related, options: DetachOptions = {}): void {
        this.clearForeignAttributes(model, options);
        this.clearInverseRelations(model);

        if (options.delete) {
            model.markForDeletion();
        }

        if (
            !model.exists() ||
            !isUsingSameDocument(this.parent.getDocumentUrl(), this as Relation, model) ||
            this[DETACHED_MODELS]?.includes(model)
        ) {
            return;
        }

        this[DETACHED_MODELS] = (this[DETACHED_MODELS] ?? []).concat([model]);
    }

    protected softDeletes(model: Related): boolean {
        return model.exists() && model.static().usesSoftDeletes();
    }

    protected async deleteDetachedModels(models: Related[]): Promise<void> {
        const now = new Date();
        const documentUrl = this.parent.getDocumentUrl();
        const deletingUrls = new Set<string>();
        const existingModels = models.filter((model) => model.exists());
        const isInSameDocument = (model: Related) => isUsingSameDocument(documentUrl, this as Relation, model);
        const sameDocumentModels = existingModels.filter(isInSameDocument);

        sameDocumentModels.forEach((model) => markForDeletion(model, deletingUrls));

        const cascade = await cascadeDeletes(sameDocumentModels, deletingUrls);

        try {
            await deleteModels(
                arrayUnique([
                    ...existingModels.filter((model) => !isInSameDocument(model)),
                    ...cascade.otherDocumentModels,
                ]),
                { deletingUrls, date: now },
            );

            if (this.parent.exists() && this.parent.isDirty()) {
                await this.parent.save({ date: now });

                return;
            }

            await emitModelInstanceEvent(this.parent, 'updated');
        } finally {
            cascade.markedModels.forEach((model) => model.unmarkForDeletion());
        }
    }

    protected forgetDetachedModel(model: Related): void {
        model.unmarkForDeletion();

        if (!this[DETACHED_MODELS]?.includes(model)) {
            return;
        }

        this[DETACHED_MODELS] = this[DETACHED_MODELS].filter((detachedModel) => detachedModel !== model);
    }

    protected getInverseRelations(model: Related): Relation[] {
        const schema = getSchema(model.static());
        const names =
            this.inverseRelationNames.get(schema) ??
            tap(
                Object.keys(getSchema(this.relatedClass).relations).filter((relationName) =>
                    model.getRelation(relationName).isInverseOf(this as Relation),
                ),
                (relationNames) => this.inverseRelationNames.set(schema, relationNames),
            );

        return names.map((relationName) => model.getRelation(relationName));
    }

    protected clearInverseRelations(model: Related): void {
        for (const relationInstance of this.getInverseRelations(model)) {
            if (!relationInstance.loaded) {
                continue;
            }

            if (isSingleModelRelation(relationInstance) && relationInstance.related === this.parent) {
                relationInstance.related = null;

                if (relationInstance[NEW_MODEL] === this.parent) {
                    delete relationInstance[NEW_MODEL];
                }

                if (relationInstance[MODEL_IN_SAME_DOCUMENT] === this.parent) {
                    delete relationInstance[MODEL_IN_SAME_DOCUMENT];
                }
            }

            if (isMultiModelRelation(relationInstance) && relationInstance.isRelated(this.parent)) {
                const isParent = (related: Model) => related === this.parent;

                relationInstance.related = relationInstance.related?.filter((related) => !isParent(related));
                relationInstance[NEW_MODELS] = relationInstance[NEW_MODELS]?.filter((related) => !isParent(related));
                relationInstance[MODELS_IN_SAME_DOCUMENT] = relationInstance[MODELS_IN_SAME_DOCUMENT]?.filter(
                    (related) => !isParent(related),
                );
            }
        }
    }

    protected setInverseRelations(model: Related): void {
        for (const relationInstance of this.getInverseRelations(model)) {
            relationInstance.setForeignAttributes(this.parent);

            if (isSingleModelRelation(relationInstance)) {
                relationInstance.setRelated(this.parent);
            }

            if (isMultiModelRelation(relationInstance) && !relationInstance.remainsUnloadedAfterAttach()) {
                relationInstance.addRelated(this.parent);
            }

            if (relationInstance[DETACHED_MODELS]?.includes(this.parent)) {
                relationInstance.forgetDetachedModel(this.parent);
            }
        }
    }

    protected isInverseOf(other: Relation): boolean {
        const isInstanceOf = (inverseClass: Constructor<Relation>) => other instanceof inverseClass;

        if (this.static().inverseBelongsToRelationClasses.some(isInstanceOf)) {
            return (
                isModelClassOrSubclass(other.parent.static(), this.relatedClass) &&
                other.foreignKeyName === this.foreignKeyName &&
                other.localKeyName === this.localKeyName
            );
        }

        if (this.static().inverseHasRelationClasses.some(isInstanceOf)) {
            return (
                isModelClassOrSubclass(other.parent.static(), this.relatedClass) &&
                this.foreignKeyName === other.foreignKeyName &&
                this.localKeyName === other.localKeyName
            );
        }

        return false;
    }
}
