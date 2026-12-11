import { belongsToOne, defineSchema } from 'soukai-bis';
import { url } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'ListItem',
    fields: {
        movieUrl: url().rdfProperty('item'),
    },
    relations: {
        movie: belongsToOne('Movie', 'movieUrl').usingSameDocument(),
    },
});
