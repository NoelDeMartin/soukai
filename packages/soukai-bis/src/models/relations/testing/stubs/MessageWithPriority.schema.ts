import { defineSchema } from 'soukai-bis';
import { number } from 'zod';

import Message from './Message';

export default defineSchema(Message, {
    fields: {
        priority: number().optional(),
    },
});
