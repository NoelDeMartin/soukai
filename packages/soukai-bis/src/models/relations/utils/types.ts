import type { Constructor, Override, Pretty } from '@noeldemartin/utils';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';

import type MultiModelRelation from '../MultiModelRelation';
import type Relation from '../Relation';

/* oxlint-disable typescript/no-explicit-any */

export type RelationConstructor<T extends Relation = Relation> = Constructor<T> & Omit<typeof Relation, 'new'>;
export type RelatedModelReferences<Related extends Model> = Related | string | (Related | string)[];
export type AnyMultiModelRelation = MultiModelRelation<any, any, any>;
export type GetRelatedModelInput<
    TRelatedClass extends ModelConstructor,
    ForeignKeyName extends keyof GetModelInput<TRelatedClass>,
> = Pretty<Override<GetModelInput<TRelatedClass>, { [K in ForeignKeyName]?: GetModelInput<TRelatedClass>[K] }>>;
