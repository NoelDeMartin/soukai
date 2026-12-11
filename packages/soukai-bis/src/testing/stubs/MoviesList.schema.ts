import { belongsToMany, defineSchema } from 'soukai-bis';
import { array, string, url } from 'zod';

export default defineSchema({
    rdfContext: 'https://schema.org/',
    rdfClass: 'ItemList',
    fields: {
        name: string(),
        itemUrls: array(url()).rdfProperty('itemListElement').default([]),
    },
    relations: {
        items: belongsToMany('MoviesListItem', 'itemUrls').usingSameDocument(),
    },
});
