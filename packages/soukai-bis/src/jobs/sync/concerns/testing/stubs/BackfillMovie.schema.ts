import { defineSchema } from 'soukai-bis';
import { array, string } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'Movie',
    fields: {
        name: string(),
        about: string().optional(),
        keywords: array(string()).optional(),
        director: string().optional(),
    },
});
