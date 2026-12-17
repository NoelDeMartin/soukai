import { defineSchema } from 'soukai-bis';

import Message from './Message';

export default defineSchema(Message, {
    rdfClasses: ['https://example.org/Message', 'https://example.org/Reminder', 'https://example.org/Scheduled'],
});
