import { mixed } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';

import HasRelation from './HasRelation';
import type { LoadFromDocumentRDFOptions, RelationLoadOptions } from './Relation';
import SingleModelRelation from './SingleModelRelation';
import { MODEL_IN_SAME_DOCUMENT, NEW_MODEL } from './utils/internals';

export default class HasOneRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
    ForeignKeyName extends keyof GetModelInput<RelatedClass> = keyof GetModelInput<RelatedClass>,
> extends mixed(SingleModelRelation, [HasRelation])<Parent, Related, RelatedClass, ForeignKeyName> {
    public async load(options: RelationLoadOptions = {}): Promise<Related | null> {
        this.related = await this.loadRelatedModel(options);

        return this.related;
    }

    public async loadFromDocumentRDF(quads: Quad[], options: LoadFromDocumentRDFOptions = {}): Promise<void> {
        const localKey = this.parent.getAttribute(this.localKeyName);
        const allRelated = await this.relatedClass.fromRDF(quads).all(options);
        const related = allRelated.find((model) => model.getAttribute(this.requireForeignKeyName()) === localKey);

        this.related = related;
        this.documentModelsLoaded = true;

        if (related) {
            this[MODEL_IN_SAME_DOCUMENT] = related;

            delete this[NEW_MODEL];
        } else if (this.usingSameDocument) {
            this.related = null;

            delete this[NEW_MODEL];
        }
    }

    public isEmpty(): boolean | null {
        if (!this.usingSameDocument && !this.loaded && this.parent.exists()) {
            return null;
        }

        return super.isEmpty();
    }

    public async remove(): Promise<void> {
        this.assertLoaded('remove');

        const related = this.detach();

        if (!related) {
            return;
        }

        await this.persistRemovedModels([related]);
    }

    private async loadRelatedModel(options: RelationLoadOptions): Promise<Related | null> {
        const localKey = this.parent.getAttribute(this.localKeyName);

        if (!localKey) {
            return null;
        }

        const foreignKeyName = this.requireForeignKeyName();

        if (this.usingSameDocument) {
            const documentUrl = this.parent.getDocumentUrl();

            if (!documentUrl || !this.parent.exists()) {
                return null;
            }

            const engine = this.parent.static().requireEngine();
            const document = await engine.readDocument(documentUrl);
            const relatedModels = await this.relatedClass.fromDocument(document).all({
                modelsCache: this.getDocumentModelsCache(),
                includeSoftDeleted: options.includeSoftDeleted,
            });

            return relatedModels.find((model) => model.getAttribute(foreignKeyName) === localKey) ?? null;
        }

        const relatedModels = await this.loadAllRelatedModels(options);

        return relatedModels.find((model) => model.getAttribute(foreignKeyName) === localKey) ?? null;
    }
}
