import { Model } from 'soukai-bis';

export default class ContainerFilesModel extends Model {
    public static override sync = { files: true };
}
