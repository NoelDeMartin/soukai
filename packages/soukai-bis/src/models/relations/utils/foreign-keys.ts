import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import { getSchema } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import { ZodError } from 'zod';

export function validateForeignKeysRemoval(model: Model, foreignKeyName: string, removedKeys: unknown[]): void {
    const foreignValue = model.getAttribute(foreignKeyName);
    const remainingValue = Array.isArray(foreignValue)
        ? foreignValue.filter((value) => !removedKeys.includes(value))
        : undefined;

    try {
        getSchema(model.static()).fields.def.shape[foreignKeyName]?.parse(remainingValue);
    } catch (error) {
        if (error instanceof ZodError) {
            throw new InvalidAttributeError(model.static('modelName'), foreignKeyName, error);
        }

        throw error;
    }
}
