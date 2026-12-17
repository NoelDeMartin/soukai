import { contains, defineContainerSchema } from 'soukai-bis';

export default defineContainerSchema({
    rdfClasses: ['http://www.w3.org/ns/ldp#Container', 'https://example.org/MessagesFolder'],
    relations: {
        messages: contains('Message').polymorphic(),
    },
});
