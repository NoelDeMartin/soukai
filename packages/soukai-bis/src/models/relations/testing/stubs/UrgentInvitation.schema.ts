import { defineSchema } from 'soukai-bis';

import Invitation from './Invitation';

export default defineSchema(Invitation, {
    rdfClasses: ['https://example.org/Message', 'https://example.org/Invitation', 'https://example.org/Urgent'],
});
