import SoukaiError from './SoukaiError';

export default class FileAlreadyExistsError extends SoukaiError {
    constructor(public readonly url: string) {
        super(`Could not create file with url '${url}' because it is already in use.`);
    }
}
