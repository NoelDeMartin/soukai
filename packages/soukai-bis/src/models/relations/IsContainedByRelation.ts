import { objectOnly, requireUrlParentDirectory, tap } from '@noeldemartin/utils';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import type { DeleteFileOptions, UploadFileOptions } from 'soukai-bis/lib/internals/files';
import { refreshComputedAttributes } from 'soukai-bis/models/computed-attributes/registry';
import type Container from 'soukai-bis/models/ldp/Container';
import { isContainerClass } from 'soukai-bis/models/ldp/utils';
import { tracksLocalChanges } from 'soukai-bis/models/local-changes';
import type Model from 'soukai-bis/models/Model';
import type { GetModelInput, ModelConstructor } from 'soukai-bis/models/types';

import type { RelationLoadOptions, RelationOptions } from './Relation';
import SingleModelRelation from './SingleModelRelation';
import type { GetRelatedModelInput } from './utils/types';

export default class IsContainedByRelation<
    Parent extends Model = Model,
    Related extends Container = Container,
    RelatedClass extends ModelConstructor<Related> & typeof Container = ModelConstructor<Related> & typeof Container,
> extends SingleModelRelation<Parent, Related, RelatedClass, 'resourceUrls'> {
    public static validateRelatedClass(parentClass: ModelConstructor, relatedClass: unknown): void {
        if (isContainerClass(relatedClass)) {
            return;
        }

        throw new SoukaiError(
            `Relation for model ${parentClass.modelName} is not defined correctly, ` +
                'related value is not a solid container class.',
        );
    }

    public constructor(parent: Parent, relatedClass: RelatedClass, options: RelationOptions = {}) {
        super(parent, relatedClass, { ...options, foreignKeyName: 'resourceUrls' });
    }

    public async load(options: RelationLoadOptions = {}): Promise<Related | null> {
        if (!this.parent.url) {
            return null;
        }

        const containerUrl = requireUrlParentDirectory(this.parent.url);

        this.related = await this.findRelatedByUrl(containerUrl, options);

        return this.related;
    }

    public async uploadFile(blob: Blob, options: UploadFileOptions = {}): Promise<string> {
        this.assertNotEmpty('uploadFile');

        return tap(
            this.related.uploadFile(blob, {
                ...options,
                trackLocalChanges: options.trackLocalChanges ?? tracksLocalChanges(this.parent.static()),
            }),
            async () => {
                await refreshComputedAttributes([this.parent]);
            },
        );
    }

    public async deleteFile(url: string, options: DeleteFileOptions = {}): Promise<void> {
        this.assertNotEmpty('deleteFile');

        await this.related.deleteFile(url, {
            ...options,
            trackLocalChanges: options.trackLocalChanges ?? tracksLocalChanges(this.parent.static()),
        });
        await refreshComputedAttributes([this.parent]);
    }

    public async loadFromDocumentRDF(): Promise<void> {
        // Nothing to do here
    }

    public isEmpty(): false {
        return false;
    }

    public addForeignAttributes<T extends GetRelatedModelInput<RelatedClass, 'resourceUrls'>>(attributes: T): T {
        const relatedAttributes = attributes as GetModelInput<RelatedClass>;
        const parentDocumentUrl = this.parent.getDocumentUrl();

        if (!parentDocumentUrl || !this.parent.url || relatedAttributes.resourceUrls?.includes(parentDocumentUrl)) {
            return attributes;
        }

        relatedAttributes.resourceUrls = (relatedAttributes.resourceUrls ?? []).concat([parentDocumentUrl]);

        return attributes;
    }

    public setForeignAttributes(related: Related): void {
        const attributes = objectOnly(related.getAttributes(), ['resourceUrls']) as GetModelInput<RelatedClass>;

        this.addForeignAttributes(attributes);

        related.setAttribute('resourceUrls', attributes['resourceUrls']);
    }

    public clearForeignAttributes(related: Related): void {
        const parentDocumentUrl = this.parent.getDocumentUrl();

        if (!parentDocumentUrl || !related.resourceUrls.includes(parentDocumentUrl)) {
            return;
        }

        related.setAttribute(
            'resourceUrls',
            related.resourceUrls.filter((url) => url !== parentDocumentUrl),
        );
    }
}
