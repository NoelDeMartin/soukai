import type { Quad } from '@rdfjs/types';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { getDocumentQuads } from 'soukai-bis/models/internals/rdf';
import type Model from 'soukai-bis/models/Model';
import type { ModelConstructor } from 'soukai-bis/models/types';

import MultiModelRelation from './MultiModelRelation';
import type { DetachOptions, LoadFromDocumentRDFOptions, RelationLoadOptions } from './Relation';
import { CLASS_MARKER, MODELS_IN_SAME_DOCUMENT } from './utils/internals';
import type { GetRelatedModelInput, RelatedModelReferences } from './utils/types';

export default class DocumentContainsManyRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
> extends MultiModelRelation<Parent, Related, RelatedClass, never, [options: { delete: true }]> {
    public static [CLASS_MARKER] = ['DocumentContainsManyRelation', ...MultiModelRelation[CLASS_MARKER]];

    public async load(options: RelationLoadOptions = {}): Promise<Related[]> {
        const loadedModels = await this.loadDocumentModels(options);

        this.documentModelsLoaded = true;
        this[MODELS_IN_SAME_DOCUMENT] = loadedModels;

        return this.setLoadedModels(loadedModels);
    }

    public async loadFromDocumentRDF(quads: Quad[], options: LoadFromDocumentRDFOptions = {}): Promise<void> {
        this.related = await this.loadRelatedFromRDF(quads, options);
        this.documentModelsLoaded = true;
        this[MODELS_IN_SAME_DOCUMENT] = this.related;
    }

    public detach(related: RelatedModelReferences<Related>, options: { delete: true }): Related[] {
        this.assertDetachDeletesModels(options);

        return super.detach(related, options);
    }

    public detachAll(options: { delete: true }): Related[] {
        this.assertDetachDeletesModels(options);

        return super.detachAll(options);
    }

    public addForeignAttributes<T extends GetRelatedModelInput<RelatedClass, never>>(attributes: T): T {
        // nothing to do here, the related class doesn't have any foreign keys.

        return attributes;
    }

    public setForeignAttributes(): void {
        // nothing to do here, these models don't have any attributes pointing to each other.
    }

    public clearForeignAttributes(): void {
        // nothing to do here, these models don't have any attributes pointing to each other.
    }

    protected requiresForeignKey(): boolean {
        return false;
    }

    private assertDetachDeletesModels(options?: DetachOptions): void {
        if (options?.delete) {
            return;
        }

        throw new SoukaiError(
            "Models contained in the same document can't be detached without deleting them, " +
                'use the { delete: true } option instead.',
        );
    }

    private async loadDocumentModels(options: RelationLoadOptions): Promise<Related[]> {
        const documentUrl = this.parent.getDocumentUrl();

        if (!documentUrl || !this.parent.exists()) {
            return [];
        }

        const engine = this.parent.static().requireEngine();
        const document = await engine.readDocument(documentUrl);

        return this.loadRelatedFromRDF(getDocumentQuads(document), {
            modelsCache: this.getDocumentModelsCache(),
            includeSoftDeleted: options.includeSoftDeleted,
        });
    }
}
