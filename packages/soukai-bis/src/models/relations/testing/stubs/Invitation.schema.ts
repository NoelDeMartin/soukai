import { defineSchema } from 'soukai-bis';
import { url } from 'zod';

import Message from './Message';

export default defineSchema(Message, {
    rdfClasses: ['https://example.org/Message', 'https://example.org/Invitation'],
    fields: {
        event: url(),
    },
});
