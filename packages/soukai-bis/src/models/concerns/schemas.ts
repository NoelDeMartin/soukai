import { RDFNamedNode } from '@noeldemartin/solid-utils';
import InvalidModelDefinitionError from 'soukai-bis/errors/InvalidModelDefinitionError';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { isBooted } from 'soukai-bis/models/concerns/boot';
import { getSchema } from 'soukai-bis/models/internals/model';
import RDFClassesMatcher from 'soukai-bis/models/matching/RDFClassesMatcher';
import type { Schema } from 'soukai-bis/models/schema';
import type { ModelConstructor } from 'soukai-bis/models/types';

const IMMUTABLE_CONFIG = ['timestamps', 'immutable', 'history', 'tombstone'] as const;

export function updateModelSchema(modelClass: ModelConstructor, overrides: Schema): Schema {
    const original = getSchema(modelClass);

    if (!isBooted(modelClass)) {
        throw new SoukaiError(`Can't update the schema of ${modelClass.name} model before booting it`);
    }

    for (const property of IMMUTABLE_CONFIG) {
        if (JSON.stringify(overrides[property]) === JSON.stringify(original[property])) {
            continue;
        }

        throw new InvalidModelDefinitionError(`Can't combine schemas, ${property} should be the same.`);
    }

    for (const relation of Object.keys(overrides.relations)) {
        if (relation in original.relations) {
            continue;
        }

        throw new InvalidModelDefinitionError(`Can't combine schemas, cannot add new relation '${relation}'.`);
    }

    return {
        fields: overrides.fields,
        relations: original.relations,
        computed: original.computed,
        hooks: { ...overrides.hooks },
        timestamps: original.timestamps,
        mintsUrls: original.mintsUrls,
        immutable: original.immutable,
        history: original.history,
        tombstone: original.tombstone,
        rdfContext: { ...overrides.rdfContext },
        rdfClasses:
            overrides.rdfClasses.classes.length > 0
                ? overrides.rdfClasses.clone()
                : new RDFClassesMatcher('all', [
                      new RDFNamedNode(`${overrides.rdfContext.default}${modelClass.modelName}`),
                  ]),
        rdfDefaultResourceHash: overrides.rdfDefaultResourceHash,
        rdfDocumentLinks: {
            documentToResource: [...overrides.rdfDocumentLinks.documentToResource],
            resourceToDocument: [...overrides.rdfDocumentLinks.resourceToDocument],
        },
        rdfFieldProperties: { ...overrides.rdfFieldProperties },
        slug: overrides.slug,
    };
}
