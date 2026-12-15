import { arrayFrom, objectOnly } from '@noeldemartin/utils';
import { isUsingSameDocument } from 'soukai-bis/models/concerns/rdf';
import { emitModelInstanceEvent } from 'soukai-bis/models/events';
import { getSchema } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';
import { getFinalType } from 'soukai-bis/zod/utils';
import { ZodArray } from 'zod';

import type Relation from './Relation';
import type { DetachOptions } from './Relation';
import { validateForeignKeysRemoval } from './utils/foreign-keys';
import type { GetRelatedModelInput } from './utils/types';

export default class HasRelation<
    Parent extends Model = Model,
    Related extends Model = Model,
    RelatedClass extends ModelConstructor<Related> = ModelConstructor<Related>,
    ForeignKeyName extends keyof GetModelInput<RelatedClass> = keyof GetModelInput<RelatedClass>,
> {
    public addForeignAttributes<T extends GetRelatedModelInput<RelatedClass, ForeignKeyName>>(
        this: Relation<Parent, Related, RelatedClass, ForeignKeyName>,
        attributes: T,
    ): T {
        const foreignKey = this.parent.getAttribute(this.localKeyName);

        if (!foreignKey) {
            return attributes;
        }

        const foreignKeyName = this.requireForeignKeyName() as ForeignKeyName;
        const fieldDefinition = getSchema(this.relatedClass).fields.def.shape[String(foreignKeyName)];
        const fieldType = fieldDefinition && getFinalType(fieldDefinition);
        const foreignValue = (
            fieldType instanceof ZodArray
                ? arrayFrom(attributes[foreignKeyName], { ignoreEmptyValues: true })
                : attributes[foreignKeyName]
        ) as T[ForeignKeyName];

        if (!Array.isArray(foreignValue)) {
            attributes[foreignKeyName] = foreignKey as T[ForeignKeyName];
        } else if (!foreignValue.includes(foreignKey)) {
            attributes[foreignKeyName] = foreignValue.concat([foreignKey]) as T[ForeignKeyName];
        }

        return attributes;
    }

    public setForeignAttributes(this: Relation<Parent, Related, RelatedClass, ForeignKeyName>, related: Related): void {
        const foreignKeyName = this.requireForeignKeyName();
        const attributes = objectOnly(related.getAttributes(), [foreignKeyName]);

        this.addForeignAttributes(attributes as GetRelatedModelInput<RelatedClass, ForeignKeyName>);

        related.setAttribute(foreignKeyName, attributes[foreignKeyName]);
    }

    public clearForeignAttributes(
        this: Relation<Parent, Related, RelatedClass, ForeignKeyName>,
        related: Related,
        options: DetachOptions = {},
    ): void {
        const foreignKey = this.parent.getAttribute(this.localKeyName);

        if (options.delete || !foreignKey) {
            return;
        }

        const foreignKeyName = this.requireForeignKeyName();
        const foreignValue = related.getAttribute(foreignKeyName);

        if (Array.isArray(foreignValue)) {
            related.setAttribute(
                foreignKeyName,
                foreignValue.filter((value) => value !== foreignKey),
            );

            return;
        }

        if (foreignValue === foreignKey) {
            related.setAttribute(foreignKeyName, undefined);
        }
    }

    protected matchesForeignKey(
        this: Relation<Parent, Related, RelatedClass, ForeignKeyName>,
        model: Related,
        localKey: unknown,
    ): boolean {
        const foreignValue = model.getAttribute(this.requireForeignKeyName());

        return Array.isArray(foreignValue) ? foreignValue.includes(localKey) : foreignValue === localKey;
    }

    protected validateClearForeignAttributes(
        this: Relation<Parent, Related, RelatedClass, ForeignKeyName> &
            HasRelation<Parent, Related, RelatedClass, ForeignKeyName>,
        models: Related[],
        options: DetachOptions = {},
    ): void {
        const foreignKey = this.parent.getAttribute(this.localKeyName);

        if (options.delete || !foreignKey) {
            return;
        }

        const foreignKeyName = this.requireForeignKeyName();

        for (const model of models) {
            if (this.matchesForeignKey(model, foreignKey)) {
                validateForeignKeysRemoval(model, foreignKeyName, [foreignKey]);
            }
        }
    }

    protected async persistRemovedModels(
        this: Relation<Parent, Related, RelatedClass, ForeignKeyName>,
        models: Related[],
    ): Promise<void> {
        const existingModels = models.filter((model) => model.exists());

        if (existingModels.length === 0) {
            return;
        }

        const now = new Date();
        const documentUrl = this.parent.getDocumentUrl();
        const sameDocumentModels = existingModels.filter((model) =>
            isUsingSameDocument(documentUrl, this as Relation, model),
        );
        const otherDocumentModels = existingModels.filter((model) => !sameDocumentModels.includes(model));

        for (const model of otherDocumentModels) {
            await model.save({ date: now });
        }

        if (sameDocumentModels.length > 0 && this.parent.exists()) {
            await this.parent.save({ date: now });

            return;
        }

        await emitModelInstanceEvent(this.parent, 'updated');
    }
}
