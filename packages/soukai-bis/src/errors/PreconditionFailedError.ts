import SoukaiError from './SoukaiError';

export default class PreconditionFailedError extends SoukaiError {
    constructor(
        action: 'deleting' | 'writing',
        public readonly url: string,
    ) {
        super(`Precondition failed ${action} document '${url}'`);
    }
}
