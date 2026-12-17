import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { getDocumentQuads } from 'soukai-bis/models/internals/rdf';
import type Container from 'soukai-bis/models/ldp/Container';
import type Model from 'soukai-bis/models/Model';
import { isBootedModelInstance } from 'soukai-bis/models/registry';
import type { ModelConstructor } from 'soukai-bis/models/types';

import MultiModelRelation from './MultiModelRelation';
import type { DetachOptions, RelationLoadOptions, RelationOptions } from './Relation';
import { CLASS_MARKER } from './utils/internals';
import type { GetRelatedModelInput, RelatedModelReferences } from './utils/types';

export default class ContainsRelation<
    Parent extends Container = Container,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
> extends MultiModelRelation<Parent, Related, RelatedClass, never, [options: { delete: true }]> {
    public static [CLASS_MARKER] = ['ContainsRelation', ...MultiModelRelation[CLASS_MARKER]];

    public constructor(parent: Parent, relatedClass: RelatedClass, options: RelationOptions = {}) {
        super(parent, relatedClass, { ...options, foreignKeyName: '__unused__' as never });

        if (!isBootedModelInstance(parent, 'Container')) {
            throw new SoukaiError(
                `non-container model initialized for ContainsRelation: ${(parent as Model).static().modelName}`,
            );
        }
    }

    public addForeignAttributes<T extends GetRelatedModelInput<RelatedClass, never>>(attributes: T): T {
        // nothing to do here, the related class doesn't have any foreign keys.

        return attributes;
    }

    public setForeignAttributes(related: Related): void {
        const relatedDocumentUrl = related.getDocumentUrl();

        if (!relatedDocumentUrl) {
            related.once('saved', () => this.isRelated(related) && this.setForeignAttributes(related));

            return;
        }

        if (this.parent.resourceUrls.includes(relatedDocumentUrl)) {
            return;
        }

        this.parent.setAttribute('resourceUrls', this.parent.resourceUrls.concat([relatedDocumentUrl]));
    }

    public clearForeignAttributes(related: Related): void {
        const relatedDocumentUrl = related.getDocumentUrl();

        if (!relatedDocumentUrl || !this.parent.resourceUrls.includes(relatedDocumentUrl)) {
            return;
        }

        this.parent.setAttribute(
            'resourceUrls',
            this.parent.resourceUrls.filter((url) => url !== relatedDocumentUrl),
        );
    }

    public async load(options: RelationLoadOptions = {}): Promise<Related[]> {
        return this.setLoadedModels(await this.loadContainedModels(options));
    }

    public async loadFromDocumentRDF(): Promise<void> {
        // Nothing to do here
    }

    public isEmpty(): boolean {
        return this.parent.resourceUrls.length === 0;
    }

    public detach(related: RelatedModelReferences<Related>, options: { delete: true }): Related[] {
        this.assertDetachDeletesModels(options);

        return super.detach(related, options);
    }

    public detachAll(options: { delete: true }): Related[] {
        this.assertDetachDeletesModels(options);

        return super.detachAll(options);
    }

    public create(attributes?: GetRelatedModelInput<RelatedClass, never>): Promise<Related>;
    public create(attributes: GetRelatedModelInput<RelatedClass, never>[]): Promise<Related[]>;
    public async create(
        attributes?: GetRelatedModelInput<RelatedClass, never> | GetRelatedModelInput<RelatedClass, never>[],
    ): Promise<Related | Related[]> {
        this.assertParentExists();

        if (Array.isArray(attributes)) {
            return this.save(attributes.map((modelAttributes) => this.resolveModel(modelAttributes)));
        }

        return this.save(this.resolveModel(attributes ?? ({} as GetRelatedModelInput<RelatedClass, never>)));
    }

    public save(model: Related): Promise<Related>;
    public save(models: Related[]): Promise<Related[]>;
    public async save(modelOrModels: Related | Related[]): Promise<Related | Related[]> {
        this.assertParentExists();

        const models = Array.isArray(modelOrModels) ? modelOrModels : [modelOrModels];
        const containerUrl = this.parent.url;

        for (const model of models) {
            if (this.loaded || this.isEmpty()) {
                this.attachModel(model);
            }

            await model.save({ containerUrl });

            this.setForeignAttributes(model);
        }

        return Array.isArray(modelOrModels) ? models : models[0]!;
    }

    protected resolveModel(modelOrAttributes: Related | GetRelatedModelInput<RelatedClass, never>): Related {
        const model = super.resolveModel(modelOrAttributes);

        if (!model.url && this.parent.url) {
            model.mintUrl({ containerUrl: this.parent.url });
        }

        return model;
    }

    protected assertParentExists(): void {
        if (this.parent.exists()) {
            return;
        }

        throw new SoukaiError("Cannot save a model because the container doesn't exist");
    }

    private assertDetachDeletesModels(options?: DetachOptions): void {
        if (options?.delete) {
            return;
        }

        throw new SoukaiError(
            "Models contained in a container can't be detached without deleting them, " +
                'use the { delete: true } option instead.',
        );
    }

    private async loadContainedModels(options: RelationLoadOptions): Promise<Related[]> {
        const documentUrls = this.parent.resourceUrls;

        if (documentUrls.length === 0) {
            return [];
        }

        const engine = this.relatedClass.requireEngine();
        const documents = await engine.readDocuments({ urls: documentUrls });
        const models = await Promise.all(
            documentUrls.map(async (documentUrl) => {
                const document = documents[documentUrl];

                if (!document) {
                    return [];
                }

                return this.loadRelatedFromRDF(getDocumentQuads(document), options);
            }),
        );

        return models.flat();
    }
}
