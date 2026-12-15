import { RDFLiteral, RDFNamedNode, expandIRI } from '@noeldemartin/solid-utils';
import type { Literal, Term } from '@rdfjs/types';

const CANONICAL_ECHARS: Record<string, string> = {
    '\b': '\\b',
    '\t': '\\t',
    '\n': '\\n',
    '\f': '\\f',
    '\r': '\\r',
    '"': '\\"',
    '\\': '\\\\',
};

// oxlint-disable-next-line no-control-regex
const CONTROL_AND_SYNTAX_CHARS = /[\u0000-\u001F"\\\u007F]/;
const XML_NON_CHARS = /[\uFFFE\uFFFF]/;
const UNPAIRED_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CANONICAL_NQUADS_ESCAPED_CHARS = new RegExp(
    [CONTROL_AND_SYNTAX_CHARS, XML_NON_CHARS, UNPAIRED_SURROGATES].map((pattern) => pattern.source).join('|'),
    'g',
);

function serializeCanonicalNQuadsString(value: string): string {
    const escaped = value.replace(CANONICAL_NQUADS_ESCAPED_CHARS, (char) => {
        return CANONICAL_ECHARS[char] ?? `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    });

    return `"${escaped}"`;
}

export const CRDT_ADD_PROPERTY_OPERATION = expandIRI('crdt:AddPropertyOperation');
export const CRDT_CREATED_AT = expandIRI('crdt:createdAt');
export const CRDT_DATE = expandIRI('crdt:date');
export const CRDT_DELETE_OPERATION = expandIRI('crdt:DeleteOperation');
export const CRDT_DELETED_AT = expandIRI('crdt:deletedAt');
export const CRDT_METADATA = expandIRI('crdt:Metadata');
export const CRDT_PROPERTY = expandIRI('crdt:property');
export const CRDT_RESOURCE = expandIRI('crdt:resource');
export const CRDT_REMOVE_PROPERTY_OPERATION = expandIRI('crdt:RemovePropertyOperation');
export const CRDT_RESTORE_OPERATION = expandIRI('crdt:RestoreOperation');
export const CRDT_SET_PROPERTY_OPERATION = expandIRI('crdt:SetPropertyOperation');
export const CRDT_TOMBSTONE = expandIRI('crdt:Tombstone');
export const CRDT_UNSET_PROPERTY_OPERATION = expandIRI('crdt:UnsetPropertyOperation');
export const CRDT_UPDATED_AT = expandIRI('crdt:updatedAt');
export const CRDT_VALUE = expandIRI('crdt:value');
export const FOAF_PRIMARY_TOPIC = expandIRI('foaf:primaryTopic');
export const LDP_BASIC_CONTAINER = expandIRI('ldp:BasicContainer');
export const LDP_CONTAINER = expandIRI('ldp:Container');
export const LDP_CONTAINS = expandIRI('ldp:contains');
export const LDP_RESOURCE = expandIRI('ldp:Resource');
export const PURL_CREATED = expandIRI('purl:created');
export const PURL_MODIFIED = expandIRI('purl:modified');
export const RDF_TYPE = expandIRI('rdf:type');
export const SCHEMA_MAIN_ENTITY_OF_PAGE = expandIRI('schema:mainEntityOfPage');
export const XSD_BOOLEAN = expandIRI('xsd:boolean');
export const XSD_DATE_TIME = expandIRI('xsd:dateTime');
export const XSD_DECIMAL = expandIRI('xsd:decimal');
export const XSD_INTEGER = expandIRI('xsd:integer');
export const XSD_STRING = expandIRI('xsd:string');

export const CRDT_ADD_PROPERTY_OPERATION_OBJECT = new RDFNamedNode(CRDT_ADD_PROPERTY_OPERATION);
export const CRDT_CREATED_AT_PREDICATE = new RDFNamedNode(CRDT_CREATED_AT);
export const CRDT_DATE_PREDICATE = new RDFNamedNode(CRDT_DATE);
export const CRDT_DELETE_OPERATION_OBJECT = new RDFNamedNode(CRDT_DELETE_OPERATION);
export const CRDT_DELETED_AT_PREDICATE = new RDFNamedNode(CRDT_DELETED_AT);
export const CRDT_METADATA_OBJECT = new RDFNamedNode(CRDT_METADATA);
export const CRDT_PROPERTY_PREDICATE = new RDFNamedNode(CRDT_PROPERTY);
export const CRDT_RESOURCE_PREDICATE = new RDFNamedNode(CRDT_RESOURCE);
export const CRDT_REMOVE_PROPERTY_OPERATION_OBJECT = new RDFNamedNode(CRDT_REMOVE_PROPERTY_OPERATION);
export const CRDT_RESTORE_OPERATION_OBJECT = new RDFNamedNode(CRDT_RESTORE_OPERATION);
export const CRDT_SET_PROPERTY_OPERATION_OBJECT = new RDFNamedNode(CRDT_SET_PROPERTY_OPERATION);
export const CRDT_TOMBSTONE_OBJECT = new RDFNamedNode(CRDT_TOMBSTONE);
export const CRDT_UNSET_PROPERTY_OPERATION_OBJECT = new RDFNamedNode(CRDT_UNSET_PROPERTY_OPERATION);
export const CRDT_UPDATED_AT_PREDICATE = new RDFNamedNode(CRDT_UPDATED_AT);
export const CRDT_VALUE_PREDICATE = new RDFNamedNode(CRDT_VALUE);
export const LDP_BASIC_CONTAINER_OBJECT = new RDFNamedNode(LDP_BASIC_CONTAINER);
export const LDP_CONTAINER_OBJECT = new RDFNamedNode(LDP_CONTAINER);
export const LDP_CONTAINS_PREDICATE = new RDFNamedNode(LDP_CONTAINS);
export const LDP_RESOURCE_OBJECT = new RDFNamedNode(LDP_RESOURCE);
export const PURL_MODIFIED_PREDICATE = new RDFNamedNode(PURL_MODIFIED);
export const RDF_TYPE_PREDICATE = new RDFNamedNode(RDF_TYPE);
export const XSD_BOOLEAN_TYPE = new RDFNamedNode(XSD_BOOLEAN);
export const XSD_DATE_TIME_TYPE = new RDFNamedNode(XSD_DATE_TIME);
export const XSD_DECIMAL_TYPE = new RDFNamedNode(XSD_DECIMAL);
export const XSD_INTEGER_TYPE = new RDFNamedNode(XSD_INTEGER);

export function createRDFLiteral(value: unknown): Literal {
    if (value instanceof Date) {
        return new RDFLiteral(value.toISOString(), undefined, XSD_DATE_TIME_TYPE);
    }

    if (typeof value === 'number') {
        return new RDFLiteral(String(value), undefined, numberDatatype(value));
    }

    if (typeof value === 'boolean') {
        return new RDFLiteral(String(value), undefined, XSD_BOOLEAN_TYPE);
    }

    return new RDFLiteral(String(value));
}

export function numberDatatype(value: number): RDFNamedNode {
    return Number.isInteger(value) ? XSD_INTEGER_TYPE : XSD_DECIMAL_TYPE;
}

export function serializeTerm(term: Term): string {
    switch (term.termType) {
        case 'NamedNode':
            return `<${term.value}>`;
        case 'BlankNode':
            return `_:${term.value}`;
        case 'Literal': {
            const value = serializeCanonicalNQuadsString(term.value);

            if (term.language) {
                return `${value}@${term.language.toLowerCase()}`;
            }

            return term.datatype.value === XSD_STRING ? value : `${value}^^<${term.datatype.value}>`;
        }
        default:
            return `${term.termType}:${term.value}`;
    }
}
