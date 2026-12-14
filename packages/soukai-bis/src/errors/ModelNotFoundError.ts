import SoukaiError from './SoukaiError';

export default class ModelNotFoundError extends SoukaiError {
    public constructor(
        public readonly modelName: string,
        public readonly url: string,
    ) {
        super(`Couldn't find ${modelName} model with url '${url}'.`);
    }
}
