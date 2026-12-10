import { type Nullable, tap } from '@noeldemartin/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { emitModelInstanceEvent } from 'soukai-bis/models/events';
import { canonicalModel } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';

import Relation from './Relation';
import type { AttachOptions, DetachOptions, RelationLoadOptions } from './Relation';
import { CLASS_MARKER, MODEL_IN_OTHER_DOCUMENT_ID, MODEL_IN_SAME_DOCUMENT, NEW_MODEL } from './utils/internals';
import type { GetRelatedModelInput } from './utils/types';

export default abstract class SingleModelRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
    ForeignKeyName extends keyof GetModelInput<RelatedClass> = keyof GetModelInput<RelatedClass>,
> extends Relation<Parent, Related, RelatedClass, ForeignKeyName> {
    public static [CLASS_MARKER] = ['SingleModelRelation'];

    declare public [NEW_MODEL]?: Related;
    declare public [MODEL_IN_SAME_DOCUMENT]?: Related;
    declare public [MODEL_IN_OTHER_DOCUMENT_ID]?: string;

    public get related(): Nullable<Related> {
        return this._related as Nullable<Related>;
    }

    public set related(related: Nullable<Related>) {
        this._related = related && canonicalModel(related);

        this._related && this.setInverseRelations(this._related);
    }

    public unload(): void {
        super.unload();

        delete this[NEW_MODEL];
        delete this[MODEL_IN_SAME_DOCUMENT];
        delete this[MODEL_IN_OTHER_DOCUMENT_ID];
    }

    public attach(model: Related, options?: AttachOptions): Related;
    public attach(attributes: GetRelatedModelInput<RelatedClass, ForeignKeyName>, options?: AttachOptions): Related;

    public attach(
        modelOrAttributes: Related | GetRelatedModelInput<RelatedClass, ForeignKeyName>,
        options?: AttachOptions,
    ): Related {
        return tap(this.resolveModel(modelOrAttributes), (model) => {
            if (!this.canAttachWhileUnloaded(model)) {
                this.assertLoaded('attach');
            }

            if (this.loaded && this.related && !this.isRelated(model)) {
                throw new SoukaiError(
                    'The "attach" method can\'t be called because a related model already exists, ' +
                        'use a hasMany relationship if you want to support multiple related models.',
                );
            }

            if (options?.mintUrl) {
                this.mintRelatedUrl(model);
            }

            this.setRelated(model);
            this.forgetDetachedModel(model);
            this.setInverseRelations(model);
            this.setForeignAttributes(model);
        });
    }

    public detach(options: DetachOptions = {}): Related | null {
        this.assertLoaded('detach');

        const related = this.related;

        if (!related) {
            return null;
        }

        this.validateClearForeignAttributes([related], options);
        this.forgetRelated();
        this.detachModel(related, options);

        return related;
    }

    public async delete(): Promise<void> {
        this.assertLoaded('delete');

        const related = this.related;

        if (!related) {
            return;
        }

        if (this.softDeletes(related)) {
            await related.softDelete();

            this.forgetRelated();

            await emitModelInstanceEvent(this.parent, 'updated');

            return;
        }

        this.detach({ delete: true });

        await this.deleteDetachedModels([related]);
    }

    public isEmpty(): boolean | null {
        if (!this.documentModelsLoaded && this.parent.exists()) {
            return null;
        }

        return !(this[MODEL_IN_SAME_DOCUMENT] || this[MODEL_IN_OTHER_DOCUMENT_ID] || this[NEW_MODEL] || this.related);
    }

    public isRelated(related: Related): boolean {
        return this.related === canonicalModel(related);
    }

    public setRelated(related: Related): void {
        if (this.isRelated(related)) {
            return;
        }

        const model = canonicalModel(related);

        this.related = model;

        if (!model.exists()) {
            this[NEW_MODEL] = model;
        }
    }

    public abstract load(options?: RelationLoadOptions): Promise<Related | null>;

    protected assertLoaded(method: string): asserts this is { related: Related | null } {
        super.assertLoaded(method);
    }

    protected assertNotEmpty(method: string): asserts this is { related: Related } {
        this.assertLoaded(method);

        if (!this.related) {
            throw new SoukaiError(`The "${method}" method can't be called because the relationship is empty`);
        }
    }

    protected initializeEmptyRelation(): void {
        this.related = null;
    }

    protected forgetRelated(): Related | null {
        const related = this.related;

        if (!related) {
            return null;
        }

        this.related = null;

        if (this[NEW_MODEL] === related) {
            delete this[NEW_MODEL];
        }

        if (this[MODEL_IN_SAME_DOCUMENT] === related) {
            delete this[MODEL_IN_SAME_DOCUMENT];
        }

        if (this[MODEL_IN_OTHER_DOCUMENT_ID] === related.url) {
            delete this[MODEL_IN_OTHER_DOCUMENT_ID];
        }

        return related;
    }
}
