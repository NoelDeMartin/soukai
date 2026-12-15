import { Model } from 'soukai-bis';

export default class UnsyncedModel extends Model {
    public static override sync = false;
}
