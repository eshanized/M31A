/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import type { AgentDefinition } from './types.js';
import {
  AgentBehaviorGraph,
  buildAgentBehaviorGraph,
} from './behaviorGraph.js';

function agent(value: Record<string, unknown>): AgentDefinition {
  return value as unknown as AgentDefinition;
}

describe('AgentBehaviorGraph', () => {
  it('validates entities, deduplicates identical IDs and rejects conflicting kinds', () => {
    const graph = new AgentBehaviorGraph();
    graph.addEntity({ id: 'tool:read_file', kind: 'tool', name: 'read_file' });
    graph.addEntity({ id: 'tool:read_file', kind: 'tool', name: 'Read file' });

    expect(graph.listEntities()).toHaveLength(1);
    expect(graph.listEntities('tool')[0].name).toBe('read_file');
    expect(() =>
      graph.addEntity({ id: '', kind: 'tool', name: 'invalid' }),
    ).toThrow(/non-empty IDs and names/);
    expect(() =>
      graph.addEntity({ id: 'tool:read_file', kind: 'skill', name: 'wrong' }),
    ).toThrow(/conflicting kinds/);
  });

  it('validates relation endpoints and returns defensive sorted snapshots', () => {
    const graph = new AgentBehaviorGraph();
    graph.addEntity({ id: 'agent:a', kind: 'agent', name: 'A' });
    graph.addEntity({ id: 'tool:b', kind: 'tool', name: 'B' });
    graph.addRelation('agent:a', 'tool:b', 'uses_tool');
    graph.addRelation('agent:a', 'tool:b', 'uses_tool');

    expect(() => graph.addRelation('missing', 'tool:b', 'uses_tool')).toThrow(
      /Unknown behavior graph source/,
    );
    expect(() => graph.addRelation('agent:a', 'missing', 'uses_tool')).toThrow(
      /Unknown behavior graph target/,
    );
    expect(graph.listEntities('agent')).toEqual([
      { id: 'agent:a', kind: 'agent', name: 'A' },
    ]);
    expect(graph.listEntities('skill')).toEqual([]);
    expect(graph.listRelations('agent:a')).toHaveLength(1);
    expect(graph.listRelations('missing')).toEqual([]);

    graph.addEntity({ id: 'agent:x->y', kind: 'agent', name: 'x->y' });
    graph.addEntity({ id: 'tool:z', kind: 'tool', name: 'z' });
    graph.addEntity({ id: 'agent:x', kind: 'agent', name: 'x' });
    graph.addEntity({ id: 'tool:y->z', kind: 'tool', name: 'y->z' });
    graph.addRelation('agent:x->y', 'tool:z', 'uses_tool');
    graph.addRelation('agent:x', 'tool:y->z', 'uses_tool');
    expect(graph.listRelations('agent:x->y')).toHaveLength(1);
    expect(graph.listRelations('agent:x')).toHaveLength(1);

    const entities = graph.listEntities();
    entities[0].name = 'mutated';
    const relations = graph.listRelations();
    relations[0].kind = 'covers';
    expect(graph.listEntities()[0].name).toBe('A');
    expect(graph.listRelations()[0].kind).toBe('uses_tool');
  });

  it('finds transitive dependents with a depth bound and terminates cycles', () => {
    const graph = new AgentBehaviorGraph();
    graph.addEntity({ id: 'agent:worker', kind: 'agent', name: 'Worker' });
    graph.addEntity({ id: 'skill:review', kind: 'skill', name: 'Review' });
    graph.addEntity({ id: 'tool:read', kind: 'tool', name: 'read' });
    graph.addRelation('agent:worker', 'skill:review', 'activates_skill');
    graph.addRelation('skill:review', 'tool:read', 'uses_tool');
    graph.addRelation('tool:read', 'agent:worker', 'uses_tool');

    expect(graph.getAffectedEntities('missing')).toEqual([]);
    expect(
      graph.getAffectedEntities('tool:read', 1).map((item) => item.id),
    ).toEqual(['skill:review']);
    expect(
      graph.getAffectedEntities('tool:read', 3).map((item) => item.id),
    ).toEqual(['agent:worker', 'skill:review']);
    expect(() => graph.getAffectedEntities('tool:read', 0)).toThrow(
      /positive integer/,
    );
  });

  it('copies unresolved references on insertion and retrieval', () => {
    const graph = new AgentBehaviorGraph();
    const unresolved = {
      from: 'skill:a',
      reference: 'missing-agent',
      relation: 'activates_skill' as const,
      reason: 'unknown_agent' as const,
    };
    graph.addUnresolved(unresolved);
    unresolved.reference = 'mutated';
    const result = graph.listUnresolvedReferences();
    result[0].reference = 'also-mutated';
    expect(graph.listUnresolvedReferences()[0].reference).toBe('missing-agent');
  });
});

describe('buildAgentBehaviorGraph', () => {
  it('connects declared agents, tools, MCP servers, skills, policies and evaluations', () => {
    const graph = buildAgentBehaviorGraph({
      agents: [
        agent({
          kind: 'local',
          name: 'worker',
          displayName: 'Worker Agent',
          metadata: { filePath: '.m31a/agents/worker.md' },
          toolConfig: {
            tools: [
              'read_file',
              { name: 'edit_file' },
              { invalid: true },
              { name: 42 },
              { name: '  ' },
              null,
              '',
              '  ',
            ],
          },
          mcpServers: { filesystem: {}, github: {} },
        }),
        agent({ kind: 'remote', name: 'remote-worker' }),
      ],
      knownTools: ['read_file', 'edit_file', 'delete_file'],
      skills: [
        {
          name: 'review',
          usedByAgents: ['worker', 'missing-agent'],
          allowedTools: ['read_file', 'unknown_skill_tool', '   '],
        },
        { name: 'empty-skill' },
      ],
      policies: [
        {
          name: 'safe-tools',
          allowedTools: ['edit_file', ''],
          deniedTools: ['delete_file', '  '],
        },
        { name: 'empty-policy' },
      ],
      evaluations: [
        {
          name: 'review-eval',
          covers: [
            'tool:read_file',
            'evaluation:suite-eval',
            'agent:missing-agent',
          ],
        },
        {
          name: 'suite-eval',
          covers: ['agent:worker'],
        },
      ],
    });

    expect(graph.listEntities('agent').map((item) => item.id)).toEqual([
      'agent:remote-worker',
      'agent:worker',
    ]);
    expect(graph.listEntities('mcp_server').map((item) => item.name)).toEqual([
      'filesystem',
      'github',
    ]);
    expect(graph.listRelations().map((item) => item.kind)).toEqual(
      expect.arrayContaining([
        'uses_tool',
        'connects_to',
        'activates_skill',
        'allows_tool',
        'denies_tool',
        'covers',
      ]),
    );
    expect(graph.listUnresolvedReferences()).toEqual(
      expect.arrayContaining([
        {
          from: 'agent:missing-agent',
          reference: 'missing-agent',
          relation: 'activates_skill',
          reason: 'unknown_agent',
        },
        {
          from: 'skill:review',
          reference: 'unknown_skill_tool',
          relation: 'allows_tool',
          reason: 'unknown_tool',
        },
        {
          from: 'evaluation:review-eval',
          reference: 'agent:missing-agent',
          relation: 'covers',
          reason: 'unknown_entity',
        },
      ]),
    );
    expect(
      graph
        .listRelations('skill:review')
        .map((relation) => [relation.kind, relation.to]),
    ).toEqual([['allows_tool', 'tool:read_file']]);
    expect(
      graph.getAffectedEntities('tool:read_file').map((item) => item.id),
    ).toEqual([
      'agent:worker',
      'evaluation:review-eval',
      'evaluation:suite-eval',
      'skill:review',
    ]);
    expect(
      graph.getAffectedEntities('evaluation:suite-eval').map((item) => item.id),
    ).toEqual(['evaluation:review-eval']);
  });

  it('derives tool entities when no authoritative known-tool list is provided', () => {
    const graph = buildAgentBehaviorGraph({
      agents: [
        agent({
          kind: 'local',
          name: 'worker',
          toolConfig: { tools: [{ name: 'search' }] },
        }),
      ],
      skills: [{ name: 'docs', allowedTools: ['read_file'] }],
      policies: [{ name: 'policy', allowedTools: ['search'] }],
      evaluations: [],
    });

    expect(graph.listEntities('tool').map((item) => item.name)).toEqual([
      'read_file',
      'search',
    ]);
    expect(graph.listUnresolvedReferences()).toEqual([]);
  });

  it('supports an empty declaration set and agents without optional capabilities', () => {
    const graph = buildAgentBehaviorGraph({
      agents: [agent({ kind: 'local', name: 'plain' })],
    });
    expect(graph.listEntities()).toEqual([
      { id: 'agent:plain', kind: 'agent', name: 'plain' },
    ]);
    expect(graph.listRelations()).toEqual([]);
    expect(graph.listUnresolvedReferences()).toEqual([]);
  });
});
