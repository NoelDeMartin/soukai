import { mixed } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import { getDocumentQuads } from 'soukai-bis/models/internals/rdf';
import type Model from 'soukai-bis/models/Model';
import type { ModelConstructor } from 'soukai-bis/models/types';

import HasRelation from './HasRelation';
import MultiModelRelation from './MultiModelRelation';
import type { LoadFromDocumentRDFOptions, RelationLoadOptions } from './Relation';
import { MODELS_IN_SAME_DOCUMENT } from './utils/internals';
import type { RelatedModelReferences } from './utils/types';

export default class HasManyRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
> extends mixed(MultiModelRelation, [HasRelation])<Parent, Related, RelatedClass> {
    public async load(options: RelationLoadOptions = {}): Promise<Related[]> {
        return this.setLoadedModels(await this.loadRelatedModels(options));
    }

    public async loadFromDocumentRDF(quads: Quad[], options: LoadFromDocumentRDFOptions = {}): Promise<void> {
        const related = await this.loadRelatedModelsFromDocumentRDF(quads, options);

        this.documentModelsLoaded = true;

        if (related.length > 0) {
            this.related = related;
            this[MODELS_IN_SAME_DOCUMENT] = related;
        } else if (this.usingSameDocument) {
            this.related = [];
        }
    }

    public isEmpty(): boolean | null {
        if (!this.usingSameDocument && !this.loaded && this.parent.exists()) {
            return null;
        }

        return super.isEmpty();
    }

    public async remove(related: RelatedModelReferences<Related>): Promise<void> {
        this.assertLoaded('remove');

        await this.persistRemovedModels(this.detach(related));
    }

    public async removeAll(): Promise<void> {
        this.assertLoaded('removeAll');

        await this.persistRemovedModels(this.detachAll());
    }

    public attachesWithoutLoading(): boolean {
        return !this.usingSameDocument;
    }

    protected async loadRelatedModels(options: RelationLoadOptions = {}): Promise<Related[]> {
        const localKey = this.parent.getAttribute(this.localKeyName);

        if (!localKey) {
            return [];
        }

        if (this.usingSameDocument) {
            const documentUrl = this.parent.getDocumentUrl();

            if (!documentUrl || !this.parent.exists()) {
                return [];
            }

            const engine = this.parent.static().requireEngine();
            const document = await engine.readDocument(documentUrl);
            const relatedModels = await this.loadRelatedFromRDF(getDocumentQuads(document), {
                modelsCache: this.getDocumentModelsCache(),
                includeSoftDeleted: options.includeSoftDeleted,
            });

            return relatedModels.filter((model) => this.matchesForeignKey(model, localKey));
        }

        const relatedModels = await this.loadAllRelatedModels(options);

        return relatedModels.filter((model) => this.matchesForeignKey(model, localKey));
    }

    protected async loadRelatedModelsFromDocumentRDF(
        quads: Quad[],
        options: LoadFromDocumentRDFOptions = {},
    ): Promise<Related[]> {
        const localKey = this.parent.getAttribute(this.localKeyName);
        const allRelated = await this.loadRelatedFromRDF(quads, options);

        return allRelated.filter((model) => this.matchesForeignKey(model, localKey));
    }
}
