import { FilesSyncStrategies, Model } from 'soukai-bis';

export default class StringFilesModel extends Model {
    public static override sync = { files: FilesSyncStrategies.Document };
}
