import { mixed } from '@noeldemartin/utils';
import type { Quad } from '@rdfjs/types';
import type Model from 'soukai-bis/models/Model';
import type { ModelConstructor } from 'soukai-bis/models/types';

import BelongsToRelation from './BelongsToRelation';
import type { DetachOptions, LoadFromDocumentRDFOptions, RelationLoadOptions } from './Relation';
import SingleModelRelation from './SingleModelRelation';
import { MODEL_IN_OTHER_DOCUMENT_ID, MODEL_IN_SAME_DOCUMENT } from './utils/internals';

export default class BelongsToOneRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
> extends mixed(SingleModelRelation, [BelongsToRelation])<Parent, Related, RelatedClass> {
    public async load(options: RelationLoadOptions = {}): Promise<Related | null> {
        this.related = await this.loadRelatedModel(options);

        return this.related;
    }

    public async loadFromDocumentRDF(quads: Quad[], options: LoadFromDocumentRDFOptions = {}): Promise<void> {
        const foreignKey = this.parent.getAttribute(this.requireForeignKeyName());
        const related = foreignKey
            ? // oxlint-disable-next-line typescript/no-base-to-string
              await this.findRelatedFromRDF(quads, String(foreignKey), options)
            : null;

        this.documentModelsLoaded = true;

        if (related) {
            this[MODEL_IN_SAME_DOCUMENT] = related;
            this.related = related;
        } else if (this.usingSameDocument) {
            this.related = null;
        } else if (foreignKey) {
            // oxlint-disable-next-line typescript/no-base-to-string
            this[MODEL_IN_OTHER_DOCUMENT_ID] = String(foreignKey);
        }
    }

    public isEmpty(): boolean {
        return !this.parent.getAttribute(this.requireForeignKeyName());
    }

    public associate(url: string): void {
        const foreignKeyName = this.requireForeignKeyName();

        if (this.parent.getAttribute(foreignKeyName) === url) {
            return;
        }

        this.parent.setAttribute(foreignKeyName, url);

        if (this.related) {
            this.clearInverseRelations(this.related);
        }

        if (this.loaded) {
            this.unload();
        }

        delete this[MODEL_IN_OTHER_DOCUMENT_ID];
    }

    public disassociate(): void {
        const related = this.forgetRelated();

        this.parent.setAttribute(this.requireForeignKeyName(), undefined);

        if (related) {
            this.clearInverseRelations(related);
        }

        delete this[MODEL_IN_OTHER_DOCUMENT_ID];
    }

    public detach(options: DetachOptions = {}): Related | null {
        this.assertLoaded('detach');

        if (!this.related && !this.isEmpty()) {
            if (!this.parent.isMarkedForDeletion()) {
                this.disassociate();
            }

            return null;
        }

        return super.detach(options);
    }

    public async remove(): Promise<void> {
        this.assertLoaded('remove');

        const hadForeignKey = !this.isEmpty();
        const related = this.detach();

        if ((!related && !hadForeignKey) || !this.parent.exists()) {
            return;
        }

        await this.parent.save();
    }

    public async delete(): Promise<void> {
        this.assertLoaded('delete');

        if (!this.related && !this.isEmpty()) {
            const existing = await this.loadRelatedModel({ includeSoftDeleted: true });

            if (existing) {
                if (existing.isSoftDeleted()) {
                    return;
                }

                this.related = existing;

                await super.delete();

                return;
            }

            if (!this.parent.isMarkedForDeletion()) {
                this.disassociate();
            }

            if (this.parent.exists()) {
                await this.parent.save();
            }

            return;
        }

        await super.delete();
    }

    public forgetReplacedModels(previousAttributes: Record<string, unknown>): void {
        const foreignKeyName = this.requireForeignKeyName();
        const foreignKey = this.parent.getAttribute(foreignKeyName);
        const previousKey = previousAttributes[foreignKeyName];
        const related = this.related;

        if (previousKey === foreignKey) {
            return;
        }

        if (related) {
            const hasFinalUrl = related.exists();

            if (!hasFinalUrl || related.getAttribute(this.localKeyName) !== previousKey) {
                return;
            }

            this.forgetRelated();
            this.clearInverseRelations(related);
        }

        if (foreignKey && this.loaded) {
            this.unload();
        }
    }

    public setForeignAttributes(related: Related): void {
        const foreignKey = related.getAttribute(this.localKeyName);

        if (!foreignKey) {
            related.once('saved', () => this.isRelated(related) && this.setForeignAttributes(related));

            return;
        }

        this.parent.setAttribute(this.requireForeignKeyName(), foreignKey);
    }

    protected canAttachWhileUnloaded(model: Related): boolean {
        const foreignKey = this.parent.getAttribute(this.requireForeignKeyName());

        return !!foreignKey && foreignKey === model.getAttribute(this.localKeyName);
    }

    private async loadRelatedModel(options: RelationLoadOptions): Promise<Related | null> {
        const foreignKey = this.parent.getAttribute(this.requireForeignKeyName());

        if (!foreignKey) {
            return null;
        }

        // oxlint-disable-next-line typescript/no-base-to-string
        return this.findRelatedByUrl(String(foreignKey), {
            modelsCache: this.getDocumentModelsCache(),
            includeSoftDeleted: options.includeSoftDeleted,
        });
    }
}
