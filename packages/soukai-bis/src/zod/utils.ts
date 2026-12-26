import { RDFLiteral, RDFNamedNode } from '@noeldemartin/solid-utils';
import { arrayFrom, arrayUnique, isDevelopment, isTesting, parseDate, required } from '@noeldemartin/utils';
import type { Quad_Object } from '@rdfjs/types';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import {
    XSD_BOOLEAN,
    XSD_BOOLEAN_TYPE,
    XSD_DATE_TIME,
    XSD_DATE_TIME_TYPE,
    XSD_DECIMAL,
    XSD_INTEGER,
    createRDFLiteral,
    numberDatatype,
} from 'soukai-bis/lib/internals/rdf';
import { NONE_LANGUAGE, deepMeta, normalizeLanguageTag, unwrapType } from 'soukai-bis/zod/soukai';
import type { ZodType } from 'zod';
import { ZodArray, ZodBoolean, ZodDate, ZodNumber, ZodString, ZodURL } from 'zod';
import type { SomeType } from 'zod/v4/core';

const finalTypesCache = new WeakMap<SomeType, SomeType>();

function isRDFTerm(value: unknown): value is Quad_Object {
    return value instanceof RDFNamedNode || value instanceof RDFLiteral;
}

function getObjectLanguage(object: Quad_Object): string | undefined {
    return object.termType === 'Literal' ? normalizeLanguageTag(object.language) : undefined;
}

export function selectPrimaryLanguage(languages: string[], definition: SomeType): string | undefined {
    if (languages.length === 0) {
        return undefined;
    }

    const preferredLanguage = deepMeta(definition as ZodType, 'rdfLanguage');

    if (preferredLanguage && languages.includes(preferredLanguage)) {
        return preferredLanguage;
    }

    if (languages.includes(NONE_LANGUAGE)) {
        return NONE_LANGUAGE;
    }

    if (languages.includes('en')) {
        return 'en';
    }

    return languages.find((language) => language.startsWith('en-')) ?? languages[0];
}

export interface CastToRDFOptions {
    language?: string;
    translations?: Record<string, string>;
}

export interface CastStringResult {
    value: string;
    language?: string;
    translations?: Record<string, string>;
}

export function isArrayField(fieldDefinition: SomeType): boolean {
    return getFinalType(fieldDefinition) instanceof ZodArray;
}

export function withoutArrayDuplicates(value: unknown, definition: SomeType): unknown {
    if (!Array.isArray(value) || !isArrayField(definition) || deepMeta(definition as ZodType, 'rdfCast')) {
        return value;
    }

    return arrayUnique(value);
}

export function isStringField(fieldDefinition: SomeType): boolean {
    const finalType = getFinalType(fieldDefinition);

    return finalType instanceof ZodString && !(finalType instanceof ZodURL);
}

export function isUrlField(fieldDefinition: ZodType): boolean {
    const fieldType = getFinalType(fieldDefinition);

    return (
        fieldType instanceof ZodURL ||
        (fieldType instanceof ZodArray && getFinalType(fieldType.def.element) instanceof ZodURL)
    );
}

export function hasMalformedRDFObjects(objects: Quad_Object[], definition: SomeType): boolean {
    if (deepMeta(definition as ZodType, 'rdfCast')) {
        return false;
    }

    let finalType = getFinalType(definition);

    while (finalType instanceof ZodArray) {
        if (deepMeta(finalType.def.element as ZodType, 'rdfCast')) {
            return false;
        }

        finalType = getFinalType(finalType.def.element);
    }

    if (finalType instanceof ZodURL) {
        return objects.some((object) => object.termType !== 'NamedNode');
    }

    if (finalType instanceof ZodDate) {
        return objects.some((object) => object.termType !== 'Literal' || object.datatype?.value !== XSD_DATE_TIME);
    }

    if (finalType instanceof ZodNumber) {
        return objects.some(
            (object) =>
                object.termType !== 'Literal' ||
                (object.datatype?.value !== XSD_INTEGER && object.datatype?.value !== XSD_DECIMAL),
        );
    }

    if (finalType instanceof ZodBoolean) {
        return objects.some((object) => object.termType !== 'Literal' || object.datatype?.value !== XSD_BOOLEAN);
    }

    return false;
}

export function castTermToJavaScript(term: Quad_Object): unknown {
    if (term.termType === 'Literal') {
        switch (term.datatype?.value) {
            case XSD_DATE_TIME:
                return new Date(term.value);
            case XSD_INTEGER:
            case XSD_DECIMAL:
                return Number(term.value);
            case XSD_BOOLEAN:
                return term.value === 'true' || term.value === '1';
        }
    }

    return term.value;
}

export function castStringObjectsToJavaScript(
    objects: [Quad_Object, ...Quad_Object[]],
    definition: SomeType,
): CastStringResult {
    if (objects.length === 1) {
        const object = objects[0];
        const language = getObjectLanguage(object);

        return language ? { value: object.value, language } : { value: object.value };
    }

    const byLanguage = new Map<string, string>();
    let hasDuplicateLanguage = false;

    for (const object of objects) {
        const language = getObjectLanguage(object) ?? NONE_LANGUAGE;

        if (byLanguage.has(language)) {
            hasDuplicateLanguage = true;
            continue;
        }

        byLanguage.set(language, object.value);
    }

    if (hasDuplicateLanguage) {
        // oxlint-disable-next-line no-console
        console.warn('Multiple objects found for single value', { definition, objects });

        if (isDevelopment() || isTesting()) {
            throw new SoukaiError('Cannot cast multiple objects to a single value');
        }
    }

    const primaryKey = selectPrimaryLanguage(Array.from(byLanguage.keys()), definition) ?? NONE_LANGUAGE;
    const primaryLanguage = primaryKey === NONE_LANGUAGE ? undefined : primaryKey;
    const value = byLanguage.get(primaryKey) ?? objects[0].value;
    const translations: Record<string, string> = {};

    for (const [language, text] of byLanguage.entries()) {
        if (language === primaryKey) {
            continue;
        }

        translations[language] = text;
    }

    return {
        value,
        ...(primaryLanguage ? { language: primaryLanguage } : {}),
        ...(Object.keys(translations).length > 0 ? { translations } : {}),
    };
}

export function castToJavaScript(objects: [Quad_Object, ...Quad_Object[]], definition: SomeType): unknown {
    const deserialize = deepMeta(definition as ZodType, 'rdfCast')?.deserialize;

    if (deserialize) {
        return deserialize(objects.map(castTermToJavaScript), objects);
    }

    const finalType = getFinalType(definition);

    if (finalType instanceof ZodArray) {
        return objects.map((item) => castToJavaScript([item], finalType.def.element));
    }

    if (isStringField(definition)) {
        return castStringObjectsToJavaScript(objects, definition).value;
    }

    if (objects.length > 1) {
        // oxlint-disable-next-line no-console
        console.warn('Multiple objects found for single value', { definition, objects });

        if (isDevelopment() || isTesting()) {
            throw new SoukaiError('Cannot cast multiple objects to a single value');
        }
    }

    const object = objects[0];

    if (finalType instanceof ZodDate) {
        return new Date(object.value);
    }

    if (finalType instanceof ZodNumber) {
        return Number(object.value);
    }

    if (finalType instanceof ZodBoolean) {
        return object.value === 'true' || object.value === '1';
    }

    return castTermToJavaScript(object);
}

export function castToRDF(value: unknown, definition: SomeType, options?: CastToRDFOptions): Quad_Object[] {
    const serialize = deepMeta(definition as ZodType, 'rdfCast')?.serialize;

    if (serialize) {
        if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
            return [];
        }

        return arrayFrom(serialize(value))
            .filter((serializedValue) => serializedValue !== null && serializedValue !== undefined)
            .map((serializedValue) =>
                isRDFTerm(serializedValue) ? serializedValue : createRDFLiteral(serializedValue),
            );
    }

    const finalType = getFinalType(definition);

    if (finalType instanceof ZodArray) {
        const arrayValue = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];

        return arrayValue.flatMap((item) => castToRDF(item, finalType.def.element));
    }

    if (finalType instanceof ZodDate) {
        return [
            new RDFLiteral(
                required(parseDate(value), 'Invalid date value').toISOString(),
                undefined,
                XSD_DATE_TIME_TYPE,
            ),
        ];
    }

    if (finalType instanceof ZodNumber) {
        return [new RDFLiteral(String(value), undefined, numberDatatype(Number(value)))];
    }

    if (finalType instanceof ZodBoolean) {
        return [new RDFLiteral(String(value), undefined, XSD_BOOLEAN_TYPE)];
    }

    if (finalType instanceof ZodURL) {
        return [new RDFNamedNode(String(value))];
    }

    if (isStringField(definition)) {
        if (!options && !deepMeta(definition as ZodType, 'rdfLanguage')) {
            return value !== undefined && value !== null ? [new RDFLiteral(String(value))] : [];
        }

        const rawPrimaryLanguage = normalizeLanguageTag(
            options?.language ?? deepMeta(definition as ZodType, 'rdfLanguage'),
        );
        const primaryLanguage = rawPrimaryLanguage === NONE_LANGUAGE ? undefined : rawPrimaryLanguage;
        const primaryKey = primaryLanguage ?? NONE_LANGUAGE;
        const terms: Quad_Object[] = [];

        if (value !== undefined && value !== null) {
            terms.push(new RDFLiteral(String(value), primaryLanguage));
        }

        if (options?.translations) {
            for (const [language, translation] of Object.entries(options.translations)) {
                const normalizedLanguage = normalizeLanguageTag(language);

                if (!normalizedLanguage || normalizedLanguage === primaryKey) {
                    continue;
                }

                terms.push(
                    new RDFLiteral(translation, normalizedLanguage === NONE_LANGUAGE ? undefined : normalizedLanguage),
                );
            }
        }

        return terms;
    }

    return [new RDFLiteral(String(value))];
}

export function getFinalType(type: SomeType): SomeType {
    const cachedType = finalTypesCache.get(type);

    if (cachedType) {
        return cachedType;
    }

    const innerType = unwrapType(type);
    const finalType = innerType ? getFinalType(innerType) : type;

    finalTypesCache.set(type, finalType);

    return finalType;
}
