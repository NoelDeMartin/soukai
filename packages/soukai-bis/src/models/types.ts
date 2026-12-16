import type { SolidDocumentPermission } from '@noeldemartin/solid-utils';
import type { Constructor, Pretty } from '@noeldemartin/utils';
import type { SCHEMA } from 'soukai-bis/models/internals/model';

import type ACLAuthorization from './acl/ACLAuthorization';
import type ACPAccessControl from './acp/ACPAccessControl';
import type ACPAccessControlResource from './acp/ACPAccessControlResource';
import type Metadata from './crdts/Metadata';
import type Operation from './crdts/Operation';
import type Tombstone from './crdts/Tombstone';
import type Container from './ldp/Container';
import type Model from './Model';
import type HasManyRelation from './relations/HasManyRelation';
import type HasOneRelation from './relations/HasOneRelation';
import type { TimestampField } from './schema';

export type ContainerConstructor<T extends Container = Container> = Constructor<T> & Omit<typeof Container, 'new'>;
export type GetModelAttributes<T extends Model> = T extends Model<infer TAttributes> ? TAttributes : never;
export type StringFieldName<Attributes extends Record<string, unknown>> = string extends keyof Attributes
    ? string
    : Exclude<
          {
              [K in keyof Attributes & string]: Exclude<Attributes[K], null | undefined> extends string ? K : never;
          }[keyof Attributes & string],
          'url'
      >;
export type GetModelTimestamps<T extends Model> =
    T extends Model<Record<string, unknown>, Record<string, unknown>, infer TTimestamps> ? TTimestamps : never;
export type GetModelInput<T extends ModelConstructor> = Pretty<NonNullable<ConstructorParameters<T>[0]>>;
export type GetModelRelationName<T extends ModelConstructor> = string & keyof T[typeof SCHEMA]['relations'];
export type LegacyTimestamps = { createdAt?: Date; updatedAt?: Date };
export type ModelRDFPrefixAliases = { classes: boolean; properties: Set<string> };
export type ModelConstructor<T extends Model = Model> = Constructor<T> & Omit<typeof Model, 'new'>;
export type ModelInstanceType<T> = T extends ModelConstructor<infer TInstance> ? TInstance : never;
export type ModelWithUrl<T extends Model = Model> = T & Model & { url: string };

export type ModelWithTimestamps<
    T extends Model = Model,
    TTimestampFields extends TimestampField = GetModelTimestamps<T>,
> = T &
    Model & { [K in TTimestampFields]: Date } & {
        metadata: Metadata;
        relatedMetadata: HasOneRelation<T, Metadata, typeof Metadata>;
    };

export type ModelWithHistory<T extends Model> = T &
    Model & {
        operations: Operation[];
        relatedOperations: HasManyRelation<T, Operation, typeof Operation>;
    };

export type ModelWithTombstones<T extends Model> = T &
    Model & {
        tombstone: Tombstone;
        relatedTombstone: HasOneRelation<T, Tombstone, typeof Tombstone>;
    };

export type ModelsCache = Map<string, WeakMap<typeof Model, Model>>;

export type AuthorizationProtocol = 'wac' | 'acp';

export interface FetchPermissionsOptions {
    accessControlClass?: ModelConstructor<ACPAccessControl>;
}

export type WACAuthorizationInput = Pick<
    GetModelInput<typeof ACLAuthorization>,
    'agents' | 'agentClasses' | 'agentGroups' | 'origins' | 'modes'
>;

export type ModelPermissions =
    | {
          protocol: 'wac';
          publicPermissions: SolidDocumentPermission[] | null;
          authorizations: ModelWithUrl<ACLAuthorization>[] | null;
      }
    | {
          protocol: 'acp';
          publicPermissions: SolidDocumentPermission[] | null;
          accessControlResources: ModelWithUrl<ACPAccessControlResource>[];
          acr: { url: string; exists: boolean };
      }
    | {
          protocol: 'unknown';
          publicPermissions: SolidDocumentPermission[];
      };
