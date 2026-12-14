import SoukaiError from './SoukaiError';

export default class FileNotFoundError extends SoukaiError {
    public constructor(public readonly url: string) {
        super(`Couldn't find file '${url}'`);
    }
}
