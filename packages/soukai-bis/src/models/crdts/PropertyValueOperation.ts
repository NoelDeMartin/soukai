import { RDFNamedNode, RDFQuad } from '@noeldemartin/solid-utils';
import type { Quad, Quad_Object } from '@rdfjs/types';
import { CRDT_VALUE, CRDT_VALUE_PREDICATE, createRDFLiteral, serializeTerm } from 'soukai-bis/lib/internals/rdf';
import { compareCodePoints } from 'soukai-bis/models/crdts/helpers';
import { requireBootedModel } from 'soukai-bis/models/registry';

import type Operation from './Operation';
import Model from './PropertyValueOperation.schema';

export default class PropertyValueOperation extends Model {
    private _values: Quad_Object[] | null = null;
    declare private isNamedNode: boolean;
    declare private sourceValues: Quad_Object[] | null;

    protected initialize(...[attributes, options]: ConstructorParameters<typeof Model>): void {
        super.initialize(attributes, options);

        const valueQuads =
            options?.source?.filter(
                (quad) => quad.subject.value === attributes?.url && quad.predicate.equals(CRDT_VALUE_PREDICATE),
            ) ?? [];

        this.sourceValues = valueQuads.length > 0 ? valueQuads.map((quad) => quad.object) : null;
        this.isNamedNode = valueQuads[0]?.object.termType === 'NamedNode';
    }

    public get values(): Quad_Object[] {
        this._values ??=
            this.sourceValues ??
            this.value.map((value) => (this.isNamedNode ? new RDFNamedNode(value) : createRDFLiteral(value)));

        return this._values;
    }

    public setValues(values: Quad_Object[]): this {
        this._values = values;

        return this;
    }

    public setNamedNode(isNamedNode: boolean): this {
        this._values = null;
        this.sourceValues = null;
        this.isNamedNode = isNamedNode;

        return this;
    }

    public createDocumentOperations(): Operation[] {
        const SetPropertyOperation = requireBootedModel('SetPropertyOperation');

        return [
            ...super.createDocumentOperations(),
            new SetPropertyOperation({
                resourceUrl: this.requireUrl(),
                property: CRDT_VALUE,
                value: this.value,
                date: this.date,
            })
                .setPredicate(CRDT_VALUE_PREDICATE)
                .setNamedNode(this.isNamedNode)
                .setValues(this.values),
        ];
    }

    protected getHashContent(): string[] {
        return [...super.getHashContent(), ...this.values.map((value) => serializeTerm(value)).sort(compareCodePoints)];
    }

    protected getValueQuads(): Quad[] {
        return this.values.map((value) => new RDFQuad(this.subject, this.predicate, value));
    }
}
