import { defineSchema, isContainedBy } from 'soukai-bis';
import { string, url } from 'zod';

export default defineSchema({
    rdfContext: 'https://example.org/',
    rdfClass: 'Message',
    fields: {
        text: string(),
        feedUrl: url().rdfProperty('feed').optional(),
    },
    relations: {
        folder: isContainedBy('Container').polymorphic(),
    },
});
