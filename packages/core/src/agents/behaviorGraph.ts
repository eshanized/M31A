/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { AgentDefinition } from './types.js';

export type BehaviorEntityKind =
  | 'agent'
  | 'tool'
  | 'mcp_server'
  | 'skill'
  | 'policy'
  | 'evaluation';

export type BehaviorRelationKind =
  | 'uses_tool'
  | 'connects_to'
  | 'activates_skill'
  | 'allows_tool'
  | 'denies_tool'
  | 'covers';

export interface BehaviorGraphEntity {
  id: string;
  kind: BehaviorEntityKind;
  name: string;
  sourcePath?: string;
}

export interface BehaviorGraphRelation {
  id: string;
  from: string;
  to: string;
  kind: BehaviorRelationKind;
  provenance: 'explicit_configuration';
}

export interface UnresolvedBehaviorReference {
  from: string;
  reference: string;
  relation: BehaviorRelationKind;
  reason: 'unknown_agent' | 'unknown_tool' | 'unknown_entity';
}

export interface BehaviorSkillDeclaration {
  name: string;
  usedByAgents?: readonly string[];
  allowedTools?: readonly string[];
  sourcePath?: string;
}

export interface BehaviorPolicyDeclaration {
  name: string;
  allowedTools?: readonly string[];
  deniedTools?: readonly string[];
  sourcePath?: string;
}

export interface BehaviorEvaluationDeclaration {
  name: string;
  covers: readonly string[];
  sourcePath?: string;
}

export interface AgentBehaviorGraphInput {
  agents: readonly AgentDefinition[];
  knownTools?: readonly string[];
  skills?: readonly BehaviorSkillDeclaration[];
  policies?: readonly BehaviorPolicyDeclaration[];
  evaluations?: readonly BehaviorEvaluationDeclaration[];
}

function nonEmpty(value: string): boolean {
  return value.trim().length > 0;
}

function toolName(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return nonEmpty(value) ? value.trim() : undefined;
  }
  if (typeof value !== 'object' || value === null || !('name' in value)) {
    return undefined;
  }
  const name = value.name;
  return typeof name === 'string' && nonEmpty(name) ? name.trim() : undefined;
}

function entityId(kind: BehaviorEntityKind, name: string): string {
  return kind + ':' + name.trim();
}

export class AgentBehaviorGraph {
  private readonly entities = new Map<string, BehaviorGraphEntity>();
  private readonly relations = new Map<string, BehaviorGraphRelation>();
  private readonly unresolved: UnresolvedBehaviorReference[] = [];

  addEntity(entity: BehaviorGraphEntity): void {
    if (!nonEmpty(entity.id) || !nonEmpty(entity.name)) {
      throw new Error(
        'Behavior graph entities require non-empty IDs and names.',
      );
    }
    const existing = this.entities.get(entity.id);
    if (existing && existing.kind !== entity.kind) {
      throw new Error(
        'Behavior graph entity "' + entity.id + '" has conflicting kinds.',
      );
    }
    if (!existing) {
      this.entities.set(entity.id, { ...entity });
    }
  }

  addRelation(from: string, to: string, kind: BehaviorRelationKind): void {
    if (!this.entities.has(from)) {
      throw new Error('Unknown behavior graph source entity "' + from + '".');
    }
    if (!this.entities.has(to)) {
      throw new Error('Unknown behavior graph target entity "' + to + '".');
    }
    const id = kind + ':' + from + '->' + to;
    this.relations.set(id, {
      id,
      from,
      to,
      kind,
      provenance: 'explicit_configuration',
    });
  }

  listEntities(kind?: BehaviorEntityKind): BehaviorGraphEntity[] {
    return [...this.entities.values()]
      .filter((entity) => kind === undefined || entity.kind === kind)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((entity) => ({ ...entity }));
  }

  listRelations(from?: string): BehaviorGraphRelation[] {
    return [...this.relations.values()]
      .filter((relation) => from === undefined || relation.from === from)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((relation) => ({ ...relation }));
  }

  listUnresolvedReferences(): UnresolvedBehaviorReference[] {
    return this.unresolved.map((reference) => ({ ...reference }));
  }

  getAffectedEntities(
    entityIdValue: string,
    maxDepth = 8,
  ): BehaviorGraphEntity[] {
    if (!this.entities.has(entityIdValue)) {
      return [];
    }
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) {
      throw new Error('maxDepth must be a positive integer.');
    }

    const visited = new Set<string>([entityIdValue]);
    const queue: Array<{ id: string; depth: number }> = [
      { id: entityIdValue, depth: 0 },
    ];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.depth >= maxDepth) {
        continue;
      }
      for (const relation of this.relations.values()) {
        if (relation.to !== current.id || visited.has(relation.from)) {
          continue;
        }
        visited.add(relation.from);
        queue.push({ id: relation.from, depth: current.depth + 1 });
      }
    }

    visited.delete(entityIdValue);
    return [...visited]
      .map((id) => this.entities.get(id)!)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((entity) => ({ ...entity }));
  }

  addUnresolved(reference: UnresolvedBehaviorReference): void {
    this.unresolved.push({ ...reference });
  }
}

export function buildAgentBehaviorGraph(
  input: AgentBehaviorGraphInput,
): AgentBehaviorGraph {
  const graph = new AgentBehaviorGraph();
  const knownTools =
    input.knownTools === undefined ? undefined : new Set(input.knownTools);

  const addToolRelation = (
    from: string,
    name: string,
    relation: 'uses_tool' | 'allows_tool' | 'denies_tool',
  ): void => {
    const target = entityId('tool', name);
    if (knownTools && !knownTools.has(name)) {
      graph.addUnresolved({
        from,
        reference: name,
        relation,
        reason: 'unknown_tool',
      });
      return;
    }
    graph.addEntity({ id: target, kind: 'tool', name });
    graph.addRelation(from, target, relation);
  };

  for (const agent of input.agents) {
    const id = entityId('agent', agent.name);
    graph.addEntity({
      id,
      kind: 'agent',
      name: agent.displayName?.trim() || agent.name,
      sourcePath: agent.metadata?.filePath,
    });

    if (agent.kind === 'local') {
      for (const configuredTool of agent.toolConfig?.tools ?? []) {
        const name = toolName(configuredTool);
        if (name) {
          addToolRelation(id, name, 'uses_tool');
        }
      }
      for (const serverName of Object.keys(agent.mcpServers ?? {}).sort()) {
        const serverId = entityId('mcp_server', agent.name + '/' + serverName);
        graph.addEntity({
          id: serverId,
          kind: 'mcp_server',
          name: serverName,
          sourcePath: agent.metadata?.filePath,
        });
        graph.addRelation(id, serverId, 'connects_to');
      }
    }
  }

  for (const skill of input.skills ?? []) {
    const id = entityId('skill', skill.name);
    graph.addEntity({
      id,
      kind: 'skill',
      name: skill.name,
      sourcePath: skill.sourcePath,
    });
    for (const agentName of skill.usedByAgents ?? []) {
      const agentId = entityId('agent', agentName);
      if (graph.listEntities().some((entity) => entity.id === agentId)) {
        graph.addRelation(agentId, id, 'activates_skill');
      } else {
        graph.addUnresolved({
          from: id,
          reference: agentName,
          relation: 'activates_skill',
          reason: 'unknown_agent',
        });
      }
    }
    for (const name of skill.allowedTools ?? []) {
      addToolRelation(id, name, 'uses_tool');
    }
  }

  for (const policy of input.policies ?? []) {
    const id = entityId('policy', policy.name);
    graph.addEntity({
      id,
      kind: 'policy',
      name: policy.name,
      sourcePath: policy.sourcePath,
    });
    for (const name of policy.allowedTools ?? []) {
      addToolRelation(id, name, 'allows_tool');
    }
    for (const name of policy.deniedTools ?? []) {
      addToolRelation(id, name, 'denies_tool');
    }
  }

  for (const evaluation of input.evaluations ?? []) {
    const id = entityId('evaluation', evaluation.name);
    graph.addEntity({
      id,
      kind: 'evaluation',
      name: evaluation.name,
      sourcePath: evaluation.sourcePath,
    });
    for (const coveredId of evaluation.covers) {
      const target = graph
        .listEntities()
        .find((entity) => entity.id === coveredId);
      if (target) {
        graph.addRelation(id, target.id, 'covers');
      } else {
        graph.addUnresolved({
          from: id,
          reference: coveredId,
          relation: 'covers',
          reason: 'unknown_entity',
        });
      }
    }
  }

  return graph;
}
