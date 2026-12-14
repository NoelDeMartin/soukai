import type Model from 'soukai-bis/models/Model';

import SoukaiError from './SoukaiError';

export default class RelationNotLoadedError extends SoukaiError {
    public constructor(
        public readonly model: Model,
        public readonly relation: string,
        message?: string,
    ) {
        super(message ?? `Relation ${relation} not loaded on ${model.static().modelName}`);
    }
}
