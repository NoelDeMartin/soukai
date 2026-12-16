import { defineSchema } from 'soukai-bis';
import z from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'Movie',
    timestamps: false,
    fields: {
        name: z.string(),
    },
});
