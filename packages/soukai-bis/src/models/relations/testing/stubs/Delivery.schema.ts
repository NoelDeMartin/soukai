import { belongsToOne, defineSchema } from 'soukai-bis';
import { url } from 'zod';

export default defineSchema({
    rdfContext: 'https://example.org/',
    rdfClass: 'Delivery',
    fields: {
        messageUrl: url().rdfProperty('message').optional(),
        linkedMessageUrl: url().rdfProperty('linkedMessage').optional(),
    },
    relations: {
        message: belongsToOne('Message', 'messageUrl').usingSameDocument().polymorphic(),
        plainMessage: belongsToOne('Message', 'messageUrl').usingSameDocument(),
        linkedMessage: belongsToOne('Message', 'linkedMessageUrl').polymorphic(),
    },
});
