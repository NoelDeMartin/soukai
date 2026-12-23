import { RDFNamedNode, RDFQuad } from '@noeldemartin/solid-utils';
import type { SolidDocument } from '@noeldemartin/solid-utils';
import { tap, urlRoute, weakMemo } from '@noeldemartin/utils';
import type { BlankNode, NamedNode, Quad, Term } from '@rdfjs/types';
import { RDF_TYPE } from 'soukai-bis/lib/internals/rdf';
import { castFieldToRDF } from 'soukai-bis/models/concerns/translations';
import { getFieldRDFProperties, getSchema } from 'soukai-bis/models/internals/model';
import type Model from 'soukai-bis/models/Model';
import type { SchemaDocumentLinks } from 'soukai-bis/models/schema';

const BLANK_NODE_IRI_PREFIX = 'local://blank-node#';

function getModelSubjectUrl(model: Model): string {
    if (model.url) {
        return model.url;
    }

    const { rdfDefaultResourceHash } = getSchema(model.static());

    return rdfDefaultResourceHash ? `#${rdfDefaultResourceHash}` : '';
}

function serializeDocumentLinks(model: Model): Quad[] {
    const resourceUrl = getModelSubjectUrl(model);
    const documentUrl = model.url ? urlRoute(model.url) : '';

    return createDocumentLinkQuads(documentUrl, resourceUrl, getSchema(model.static()).rdfDocumentLinks);
}

export const quadsSourceDocumentUrls = new WeakMap<Quad[], string>();

export interface SerializeToRDFOptions {
    primaryModel?: Model;
    createSubject?: (index: number) => BlankNode | NamedNode;
}

export function createExportBlankNode(index: number): BlankNode {
    const value = `model${index}`;

    return {
        termType: 'BlankNode',
        value,
        equals: (other) => other?.termType === 'BlankNode' && other.value === value,
    };
}

export function createDocumentLinkQuads(documentUrl: string, resourceUrl: string, links: SchemaDocumentLinks): Quad[] {
    if (
        resourceUrl === documentUrl ||
        (links.documentToResource.length === 0 && links.resourceToDocument.length === 0)
    ) {
        return [];
    }

    const resourceNode = new RDFNamedNode(resourceUrl);
    const documentNode = new RDFNamedNode(documentUrl);

    return [
        ...links.documentToResource.map((predicate) => new RDFQuad(documentNode, predicate, resourceNode)),
        ...links.resourceToDocument.map((predicate) => new RDFQuad(resourceNode, predicate, documentNode)),
    ];
}

export function isBlankNodeUrl(url: string | null | undefined): boolean {
    return !!url?.startsWith(BLANK_NODE_IRI_PREFIX);
}

export function normalizeBlankNodes(quads: Quad[]): Quad[] {
    const hasBlankNodes = quads.some(
        (quad) => quad.subject.termType === 'BlankNode' || quad.object.termType === 'BlankNode',
    );

    if (!hasBlankNodes) {
        return quads;
    }

    const blankNodes = new Map<string, RDFNamedNode>();
    const mapBlankNode = (value: string): RDFNamedNode => {
        const existing = blankNodes.get(value);

        if (existing) {
            return existing;
        }

        const node = new RDFNamedNode(`${BLANK_NODE_IRI_PREFIX}${encodeURIComponent(value)}`);

        blankNodes.set(value, node);

        return node;
    };

    return quads.map((quad) => {
        const subject = quad.subject.termType === 'BlankNode' ? mapBlankNode(quad.subject.value) : quad.subject;
        const object = quad.object.termType === 'BlankNode' ? mapBlankNode(quad.object.value) : quad.object;

        if (subject === quad.subject && object === quad.object) {
            return quad;
        }

        return new RDFQuad(subject, quad.predicate, object);
    });
}

export function convertToRelativeQuads(quads: Quad[], documentUrl: string): Quad[] {
    const toRelative = <T extends Term>(term: T): T =>
        term.termType === 'NamedNode' && (term.value === documentUrl || term.value.startsWith(`${documentUrl}#`))
            ? (new RDFNamedNode(term.value.slice(documentUrl.length)) as unknown as T)
            : term;

    return quads.map((quad) => new RDFQuad(toRelative(quad.subject), quad.predicate, toRelative(quad.object)));
}

export function getDocumentQuads(document: SolidDocument): Quad[] {
    return weakMemo('document-quads', document, () =>
        tap(document.getQuads(), (quads) => quadsSourceDocumentUrls.set(quads, document.url)),
    );
}

export function serializeToRDF(models: Model[], options: SerializeToRDFOptions = {}): Quad[] {
    const quads: Quad[] = [];
    const subjectsByModelUrl = new Map<string, BlankNode | NamedNode>();
    const modelSubjects = models.map((model, index) => {
        if (!options.createSubject) {
            return { model, subject: new RDFNamedNode(getModelSubjectUrl(model)) };
        }

        const subject = options.createSubject(index);

        if (model.url) {
            subjectsByModelUrl.set(model.url, subject);
        }

        return { model, subject };
    });

    for (const { model, subject } of modelSubjects) {
        const { fields, rdfClasses } = getSchema(model.static());

        for (const rdfClass of rdfClasses.classes) {
            quads.push(new RDFQuad(subject, RDF_TYPE, rdfClass));
        }

        for (const field of Object.keys(model.getAttributes())) {
            const fieldDefinition = fields.def.shape[field];

            if (!fieldDefinition) {
                continue;
            }

            const objects = castFieldToRDF(model, field);

            for (const predicate of getFieldRDFProperties(model.static(), field)) {
                for (const object of objects) {
                    const objectSubject =
                        object.termType === 'NamedNode' ? subjectsByModelUrl.get(object.value) : undefined;

                    quads.push(new RDFQuad(subject, predicate, objectSubject ?? object));
                }
            }
        }
    }

    if (options.primaryModel) {
        quads.push(...serializeDocumentLinks(options.primaryModel));
    }

    return quads;
}
