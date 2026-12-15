import { Model } from 'soukai-bis';
import { defineSync } from 'soukai-bis/sync/registrations';

export default class ConfiguredModel extends Model {
    public static override sync = defineSync({
        path: '/custom/',
        public: true,
        singleton: true,
        files: [{ fields: ['posterUrl'] }, { availableOffline: true }],
    });
}
