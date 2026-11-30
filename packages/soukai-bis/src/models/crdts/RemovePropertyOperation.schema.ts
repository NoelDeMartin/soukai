import { defineSchema } from 'soukai-bis/models/schema';

import PropertyValueOperation from './PropertyValueOperation';
import { PROPERTY_VALUE_OPERATION_FIELDS } from './PropertyValueOperation.schema';

export default defineSchema(PropertyValueOperation, {
    rdfClass: 'RemovePropertyOperation',
    fields: PROPERTY_VALUE_OPERATION_FIELDS,
});
