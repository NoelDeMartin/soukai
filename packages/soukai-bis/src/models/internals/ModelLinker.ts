import { RDFNamedNode, RDFQuad } from '@noeldemartin/solid-utils';
import type { NamedNode, Quad } from '@rdfjs/types';
import type Model from 'soukai-bis/models/Model';
import HasManyRelation from 'soukai-bis/models/relations/HasManyRelation';
import HasOneRelation from 'soukai-bis/models/relations/HasOneRelation';
import type Relation from 'soukai-bis/models/relations/Relation';
import { isMultiModelRelation } from 'soukai-bis/models/relations/utils/helpers';

import { canonicalModel, getFieldRDFProperties, getSchema } from './model';

interface ModelNode {
    model: Model;
    subject: NamedNode;
    quads: Quad[];
}

export const TEMPORARY_RELATION_IRI_PREFIX = 'soukai-relation:';
export const TEMPORARY_INCLUDED_IRI = 'soukai-included:models';

export interface RelationTerm {
    property: string;
    multiple: boolean;
}

export default class ModelLinker {
    public readonly terms: Map<string, RelationTerm> = new Map();
    private nodes: ModelNode[];
    private nodesByModel: Map<Model, ModelNode>;
    private nodesBySubject: Map<string, ModelNode>;
    private prefixes: Record<string, string>;
    private visited: Set<ModelNode> = new Set();
    private pending: ModelNode[] = [];

    constructor(models: Model[], subjects: NamedNode[], quads: Quad[], prefixes: Record<string, string>) {
        this.nodes = models.map((model, index) => ({ model, subject: subjects[index] as NamedNode, quads: [] }));
        this.nodesByModel = new Map(this.nodes.map((node) => [canonicalModel(node.model), node]));
        this.nodesBySubject = new Map(this.nodes.map((node) => [node.subject.value, node]));
        this.prefixes = prefixes;

        for (const quad of quads) {
            this.nodesBySubject.get(quad.subject.value)?.quads.push(quad);
        }
    }

    public linkFromFirstModel(): Quad[] {
        const [firstNode] = this.nodes;

        for (const node of this.nodes) {
            if (this.visited.has(node)) {
                continue;
            }

            if (firstNode && node !== firstNode) {
                this.addLink(firstNode, TEMPORARY_INCLUDED_IRI, node);
            }

            this.visit(node);
            this.linkPendingNodes();
        }

        return this.nodes.flatMap(({ quads }) => quads);
    }

    private visit(node: ModelNode): void {
        if (this.visited.has(node)) {
            return;
        }

        this.visited.add(node);
        this.pending.push(node);
    }

    private linkPendingNodes(): void {
        for (let node = this.pending.shift(); node; node = this.pending.shift()) {
            this.linkRelations(node);
            this.visitLinkedNodes(node);
        }
    }

    private linkRelations(node: ModelNode): void {
        for (const name of Object.keys(getSchema(node.model.static()).relations)) {
            const relation = node.model.getRelation(name) as Relation;

            if (relation instanceof HasOneRelation || relation instanceof HasManyRelation) {
                this.linkInverseRelation(node, name, relation as Relation);
            } else if (relation.foreignKeyName) {
                this.linkRelatedWithoutUrl(node, relation);
            }
        }
    }

    private visitLinkedNodes(node: ModelNode): void {
        for (const { object } of node.quads) {
            const linkedNode = object.termType === 'NamedNode' && this.nodesBySubject.get(object.value);

            if (linkedNode) {
                this.visit(linkedNode);
            }
        }
    }

    private linkInverseRelation(node: ModelNode, name: string, relation: Relation): void {
        for (const relatedNode of this.getRelatedNodes(relation)) {
            if (this.visited.has(relatedNode)) {
                continue;
            }

            const properties = this.getForeignKeyProperties(relatedNode.model, relation);
            const inferredProperty = node.model.url ? undefined : properties[0];
            const property = this.removeLink(relatedNode, properties, node)?.predicate.value ?? inferredProperty;

            if (!property) {
                continue;
            }

            this.addLink(node, this.getTermIRI(this.resolveTerm(relation, name, property)), relatedNode);
            this.visit(relatedNode);
        }
    }

    private linkRelatedWithoutUrl(node: ModelNode, relation: Relation): void {
        const properties = this.getForeignKeyProperties(node.model, relation);
        const [property] = properties;

        if (!property) {
            return;
        }

        const inverseProperties = Array.from(this.terms.entries())
            .filter(([, term]) => properties.includes(term.property))
            .map(([name]) => this.getTermIRI(name));

        for (const relatedNode of this.getRelatedNodes(relation)) {
            if (relatedNode.model.url || this.findLinkIndex(relatedNode, inverseProperties, node) !== -1) {
                continue;
            }

            this.addLink(node, property, relatedNode);
        }
    }

    private resolveTerm(relation: Relation, name: string, property: string): string {
        let term = name;
        let counter = 1;

        while (term in this.prefixes || (this.terms.get(term)?.property ?? property) !== property) {
            term = `${name}${++counter}`;
        }

        this.terms.set(term, {
            property,
            multiple: isMultiModelRelation(relation) || !!this.terms.get(term)?.multiple,
        });

        return term;
    }

    private getTermIRI(term: string): string {
        return `${TEMPORARY_RELATION_IRI_PREFIX}${term}`;
    }

    private getForeignKeyProperties(model: Model, relation: Relation): string[] {
        return getFieldRDFProperties(model.static(), relation.requireForeignKeyName()).map(({ value }) => value);
    }

    private getRelatedNodes(relation: Relation): ModelNode[] {
        return relation
            .getLoadedModels()
            .map((related) => this.nodesByModel.get(canonicalModel(related)))
            .filter((node) => node !== undefined);
    }

    private addLink(from: ModelNode, property: string, to: ModelNode): void {
        from.quads.push(new RDFQuad(from.subject, new RDFNamedNode(property), to.subject));
    }

    private findLinkIndex(from: ModelNode, properties: string[], to: ModelNode): number {
        return from.quads.findIndex(
            ({ predicate, object }) => object.value === to.subject.value && properties.includes(predicate.value),
        );
    }

    private removeLink(from: ModelNode, properties: string[], to: ModelNode): Quad | undefined {
        const index = this.findLinkIndex(from, properties, to);

        return index === -1 ? undefined : from.quads.splice(index, 1)[0];
    }
}
