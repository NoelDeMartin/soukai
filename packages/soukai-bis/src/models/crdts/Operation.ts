import { RDFNamedNode, RDFQuad, rdfHash } from '@noeldemartin/solid-utils';
import type { SparqlUpdate } from '@noeldemartin/solid-utils';
import type { Quad, Quad_Object, Quad_Subject } from '@rdfjs/types';
import type EngineOperation from 'soukai-bis/engines/operations/EngineOperation';
import SoukaiError from 'soukai-bis/errors/SoukaiError';
import {
    CRDT_DATE,
    CRDT_DATE_PREDICATE,
    CRDT_RESOURCE,
    CRDT_RESOURCE_PREDICATE,
    RDF_TYPE,
    RDF_TYPE_PREDICATE,
    createRDFLiteral,
} from 'soukai-bis/lib/internals/rdf';
import type { MintUrlOptions } from 'soukai-bis/models/Model';
import { requireBootedModel } from 'soukai-bis/models/registry';

import Model from './Operation.schema';

export default class Operation extends Model implements EngineOperation {
    private _subject: Quad_Subject | null = null;

    public get subject(): Quad_Subject {
        this._subject ??= new RDFNamedNode(this.resourceUrl);

        return this._subject;
    }

    public setSubject(subject: Quad_Subject): this {
        this._subject = subject;

        return this;
    }

    // oxlint-disable-next-line typescript/no-unused-vars
    public applyToQuads(quads: Quad[]): Quad[] {
        throw new SoukaiError(`applyToQuads not implemented in ${this.static('modelName')}.`);
    }

    // oxlint-disable-next-line typescript/no-unused-vars
    public applyToSparql(sparql: SparqlUpdate): void {
        throw new SoukaiError(`applyToSparql not implemented in ${this.static('modelName')}.`);
    }

    public createDocumentOperations(): Operation[] {
        const SetPropertyOperation = requireBootedModel('SetPropertyOperation');

        return [
            new SetPropertyOperation({
                resourceUrl: this.requireUrl(),
                property: RDF_TYPE,
                value: [this],
                date: this.date,
            })
                .setNamedNode(true)
                .setPredicate(RDF_TYPE_PREDICATE)
                .setValues(this.getTypeQuads()),
            new SetPropertyOperation({
                resourceUrl: this.requireUrl(),
                property: CRDT_RESOURCE,
                value: [this.resourceUrl],
                date: this.date,
            })
                .setNamedNode(true)
                .setPredicate(CRDT_RESOURCE_PREDICATE),
            new SetPropertyOperation({
                resourceUrl: this.requireUrl(),
                property: CRDT_DATE,
                value: [this.date],
                date: this.date,
            }).setPredicate(CRDT_DATE_PREDICATE),
        ];
    }

    public getMintedUrl(): string {
        return this.url ?? this.newUrl();
    }

    protected newUrl(options: MintUrlOptions = {}): string {
        if (!this.resourceUrl) {
            return super.newUrl(options);
        }

        const urlPrefix = this.resourceUrl.includes('#')
            ? `${this.resourceUrl}-operation`
            : `${this.resourceUrl}#operation`;
        const hashSuffix =
            options.resourceHash ?? rdfHash(this.getHashStatements(new RDFNamedNode(urlPrefix)), { algorithm: 'md5' });

        return `${urlPrefix}-${hashSuffix}`;
    }

    protected getHashStatements(subject: RDFNamedNode): Quad[] {
        return [
            ...this.static()
                .getRDFClasses()
                .map((rdfClass) => new RDFQuad(subject, RDF_TYPE_PREDICATE, new RDFNamedNode(rdfClass))),
            new RDFQuad(subject, CRDT_RESOURCE_PREDICATE, new RDFNamedNode(this.resourceUrl)),
            new RDFQuad(subject, CRDT_DATE_PREDICATE, createRDFLiteral(this.date)),
        ];
    }

    protected getTypeQuads(): Quad_Object[] {
        return [];
    }
}
