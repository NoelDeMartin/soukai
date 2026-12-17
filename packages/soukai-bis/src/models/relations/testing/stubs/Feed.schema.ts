import { defineSchema, hasMany } from 'soukai-bis';

export default defineSchema({
    rdfContext: 'https://example.org/',
    rdfClass: 'Feed',
    relations: {
        messages: hasMany('Message', 'feedUrl').usingSameDocument().polymorphic(),
        publishedMessages: hasMany('Message', 'feedUrl').polymorphic(),
    },
});
