import { invade } from '@noeldemartin/utils';
import type { Quad_Object } from '@rdfjs/types';
import InvalidAttributeError from 'soukai-bis/errors/InvalidAttributeError';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import { getSchema } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import type { ModelConstructorOptions } from 'soukai-bis/models/Model';
import type { ModelConstructor } from 'soukai-bis/models/types';
import { NONE_LANGUAGE, deepMeta, normalizeLanguageTag } from 'soukai-bis/zod/soukai';
import { castToRDF, isStringField, selectPrimaryLanguage } from 'soukai-bis/zod/utils';
import { ZodError } from 'zod';
import type { SomeType } from 'zod/v4/core';

const schemaDefaultLanguagesCache = new WeakMap<SomeType, Record<string, string> | null>();

function invaded(model: Model) {
    return invade(model, [
        '_attributes',
        '_originalAttributes',
        '_attributeLanguages',
        '_originalAttributeLanguages',
        '_attributeTranslations',
        '_originalAttributeTranslations',
        'markFieldModified',
    ]);
}

function assertStringField(model: Model, field: string): void {
    const fieldDefinition = getSchema(model.static()).fields.def.shape[field];

    if (!fieldDefinition || !isStringField(fieldDefinition)) {
        throw new SoukaiError(`Field '${field}' is not a string field in ${model.static('modelName')} model.`);
    }
}

function hasPrimaryValue(model: Model, field: string): boolean {
    const value = invaded(model)._attributes[field];

    return value !== undefined && value !== null;
}

function getPrimaryLanguage(model: Model, field: string): string {
    return invaded(model)._attributeLanguages?.[field] ?? NONE_LANGUAGE;
}

function setPrimaryLanguage(model: Model, field: string, language: string): void {
    if (language === NONE_LANGUAGE) {
        clearFieldLanguage(model, field);

        return;
    }

    (invaded(model)._attributeLanguages ??= {})[field] = language;
}

function buildTranslations(
    primaryValue: unknown,
    primaryLanguage: string | undefined,
    translations: Record<string, string> | undefined,
): Record<string, string> {
    return {
        ...(typeof primaryValue === 'string' ? { [primaryLanguage ?? NONE_LANGUAGE]: primaryValue } : {}),
        ...translations,
    };
}

function deleteFieldTranslation(model: Model, field: string, language: string): void {
    const invadedModel = invaded(model);
    const fieldTranslations = invadedModel._attributeTranslations?.[field];

    if (!fieldTranslations || !(language in fieldTranslations)) {
        return;
    }

    delete fieldTranslations[language];

    if (Object.keys(fieldTranslations).length === 0) {
        clearFieldTranslations(model, field);
    }
}

export function getSchemaDefaultLanguages(modelClass: ModelConstructor): Record<string, string> | null {
    const fieldsSchema = getSchema(modelClass).fields;
    const cached = schemaDefaultLanguagesCache.get(fieldsSchema);

    if (cached !== undefined) {
        return cached;
    }

    let defaults: Record<string, string> | null = null;

    for (const [field, definition] of Object.entries(fieldsSchema.def.shape)) {
        if (!isStringField(definition)) {
            continue;
        }

        const language = deepMeta(definition, 'rdfLanguage');

        if (language) {
            (defaults ??= {})[field] = language;
        }
    }

    schemaDefaultLanguagesCache.set(fieldsSchema, defaults);

    return defaults;
}

export function initializeModelLanguages(model: Model, options: ModelConstructorOptions): void {
    const invadedModel = invaded(model);

    if (options.languages !== undefined || options.translations !== undefined) {
        if (options.languages) {
            for (const [field, language] of Object.entries(options.languages)) {
                const normalized = normalizeLanguageTag(language);

                if (normalized && hasPrimaryValue(model, field)) {
                    (invadedModel._attributeLanguages ??= {})[field] = normalized;
                }
            }
        }

        if (options.translations) {
            for (const [field, translations] of Object.entries(options.translations)) {
                if (!hasPrimaryValue(model, field)) {
                    continue;
                }

                const primaryLanguage = getPrimaryLanguage(model, field);
                let normalizedTranslations: Record<string, string> | null = null;

                for (const [language, value] of Object.entries(translations)) {
                    const normalized = normalizeLanguageTag(language);

                    if (normalized && normalized !== primaryLanguage) {
                        (normalizedTranslations ??= {})[normalized] = value;
                    }
                }

                if (normalizedTranslations) {
                    (invadedModel._attributeTranslations ??= {})[field] = normalizedTranslations;
                }
            }
        }

        return;
    }

    const defaultLanguages = getSchemaDefaultLanguages(model.static());

    if (!defaultLanguages) {
        return;
    }

    for (const [field, language] of Object.entries(defaultLanguages)) {
        if (hasPrimaryValue(model, field)) {
            (invadedModel._attributeLanguages ??= {})[field] = language;
        }
    }
}

export function applySchemaDefaultLanguage(model: Model, field: string): void {
    const invadedModel = invaded(model);

    if (hasPrimaryValue(model, field) || invadedModel._attributeLanguages?.[field]) {
        return;
    }

    const schemaLanguage = getSchemaDefaultLanguages(model.static())?.[field];

    if (schemaLanguage) {
        (invadedModel._attributeLanguages ??= {})[field] = schemaLanguage;
    }
}

export function clearFieldLanguage(model: Model, field: string): void {
    const invadedModel = invaded(model);

    if (!invadedModel._attributeLanguages || !(field in invadedModel._attributeLanguages)) {
        return;
    }

    delete invadedModel._attributeLanguages[field];

    if (Object.keys(invadedModel._attributeLanguages).length === 0) {
        invadedModel._attributeLanguages = null;
    }
}

export function clearFieldTranslations(model: Model, field: string): void {
    const invadedModel = invaded(model);

    if (!invadedModel._attributeTranslations || !(field in invadedModel._attributeTranslations)) {
        return;
    }

    delete invadedModel._attributeTranslations[field];

    if (Object.keys(invadedModel._attributeTranslations).length === 0) {
        invadedModel._attributeTranslations = null;
    }
}

export function getAttributeTranslation(model: Model, field: string, language: string): string | undefined {
    assertStringField(model, field);

    const normalized = normalizeLanguageTag(language);

    if (!normalized) {
        return undefined;
    }

    const invadedModel = invaded(model);

    if (getPrimaryLanguage(model, field) === normalized) {
        return invadedModel._attributes[field] as string | undefined;
    }

    return invadedModel._attributeTranslations?.[field]?.[normalized];
}

export function getAttributeTranslations(model: Model, field: string): Record<string, string> {
    assertStringField(model, field);

    const invadedModel = invaded(model);

    return buildTranslations(
        invadedModel._attributes[field],
        invadedModel._attributeLanguages?.[field],
        invadedModel._attributeTranslations?.[field],
    );
}

export function getOriginalAttributeTranslations(model: Model, field: string): Record<string, string> {
    assertStringField(model, field);

    const invadedModel = invaded(model);

    return buildTranslations(
        invadedModel._originalAttributes[field],
        invadedModel._originalAttributeLanguages?.[field],
        invadedModel._originalAttributeTranslations?.[field],
    );
}

export function setAttributeTranslation(model: Model, field: string, language: string, value: string): void {
    assertStringField(model, field);

    const normalized = normalizeLanguageTag(language);

    if (!normalized) {
        throw new SoukaiError(
            `Invalid language tag '${language}' for field '${field}' of ${model.static('modelName')} model.`,
        );
    }

    const fieldDefinition = getSchema(model.static()).fields.def.shape[field];
    let parsedValue: string;

    try {
        parsedValue = fieldDefinition?.parse(value) as string;
    } catch (error) {
        if (error instanceof ZodError) {
            throw new InvalidAttributeError(model.static('modelName'), field, error);
        }

        throw error;
    }

    const invadedModel = invaded(model);

    if (!hasPrimaryValue(model, field)) {
        invadedModel._attributes[field] = parsedValue;
        setPrimaryLanguage(model, field, normalized);
    } else if (getPrimaryLanguage(model, field) === normalized) {
        if (invadedModel._attributes[field] === parsedValue) {
            return;
        }

        invadedModel._attributes[field] = parsedValue;
    } else {
        const currentPrimaryLanguage = getPrimaryLanguage(model, field);

        if (invadedModel._attributeTranslations?.[field]?.[normalized] === parsedValue) {
            return;
        }

        const preferredPrimary =
            fieldDefinition && selectPrimaryLanguage([currentPrimaryLanguage, normalized], fieldDefinition);

        if (preferredPrimary === normalized) {
            const currentPrimaryValue = invadedModel._attributes[field] as string;

            ((invadedModel._attributeTranslations ??= {})[field] ??= {})[currentPrimaryLanguage] = currentPrimaryValue;
            deleteFieldTranslation(model, field, normalized);
            invadedModel._attributes[field] = parsedValue;
            setPrimaryLanguage(model, field, normalized);
        } else {
            ((invadedModel._attributeTranslations ??= {})[field] ??= {})[normalized] = parsedValue;
        }
    }

    invadedModel.markFieldModified(field);
}

export function unsetAttributeTranslation(model: Model, field: string, language: string): void {
    assertStringField(model, field);

    const normalized = normalizeLanguageTag(language);

    if (!normalized) {
        return;
    }

    const invadedModel = invaded(model);

    if (hasPrimaryValue(model, field) && getPrimaryLanguage(model, field) === normalized) {
        const fieldTranslations = invadedModel._attributeTranslations?.[field];
        const fieldDefinition = getSchema(model.static()).fields.def.shape[field];
        const nextLanguage =
            fieldTranslations && fieldDefinition
                ? selectPrimaryLanguage(Object.keys(fieldTranslations), fieldDefinition)
                : undefined;

        if (nextLanguage && fieldTranslations) {
            invadedModel._attributes[field] = fieldTranslations[nextLanguage];
            setPrimaryLanguage(model, field, nextLanguage);
            deleteFieldTranslation(model, field, nextLanguage);
            invadedModel.markFieldModified(field);

            return;
        }

        model.unsetAttribute(field);

        return;
    }

    if (invadedModel._attributeTranslations?.[field] && normalized in invadedModel._attributeTranslations[field]) {
        deleteFieldTranslation(model, field, normalized);
        invadedModel.markFieldModified(field);
    }
}

export function castFieldToRDF(model: Model, field: string, options: { original?: boolean } = {}): Quad_Object[] {
    const fieldDefinition = getSchema(model.static()).fields.def.shape[field];

    if (!fieldDefinition) {
        return [];
    }

    const invadedModel = invaded(model);
    const value = options.original ? invadedModel._originalAttributes[field] : invadedModel._attributes[field];

    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) {
        return [];
    }

    if (!isStringField(fieldDefinition)) {
        return castToRDF(value, fieldDefinition);
    }

    const language = (options.original ? invadedModel._originalAttributeLanguages : invadedModel._attributeLanguages)?.[
        field
    ];
    const translations = (
        options.original ? invadedModel._originalAttributeTranslations : invadedModel._attributeTranslations
    )?.[field];

    return language !== undefined || translations !== undefined || deepMeta(fieldDefinition, 'rdfLanguage')
        ? castToRDF(value, fieldDefinition, { language: language ?? NONE_LANGUAGE, translations })
        : castToRDF(value, fieldDefinition);
}
