import { describe, it, expect, vi } from 'vitest';
import { createStateSnapshotAsyncProcessor } from './stateSnapshotAsyncProcessor.js';
import {
  createMockEnvironment,
  createDummyNode,
  createMockProcessArgs,
} from '../testing/contextTestUtils.js';
import { NodeType } from '../graph/types.js';
import type { InboxMessage } from '../pipeline.js';
import type { InboxSnapshotImpl } from '../pipeline/inbox.js';

describe('StateSnapshotAsyncProcessor', () => {
  it('should generate a snapshot and publish it to the inbox', async () => {
    const env = createMockEnvironment();
    // Spy on the publish method
    const publishSpy = vi.spyOn(env.inbox, 'publish');

    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'point-in-time' },
    );

    const nodeA = createDummyNode(
      'ep1',
      NodeType.USER_PROMPT,
      50,
      {},
      'node-A',
    );
    const nodeB = createDummyNode(
      'ep1',
      NodeType.AGENT_THOUGHT,
      60,
      {},
      'node-B',
    );

    const targets = [nodeA, nodeB];
    await worker.process(createMockProcessArgs(targets, targets, []));

    // Ensure generateJson was called
    expect(env.llmClient.generateJson).toHaveBeenCalled();

    // Verify it published to the inbox
    expect(publishSpy).toHaveBeenCalledWith(
      'PROPOSED_SNAPSHOT',
      expect.objectContaining({
        newText:
          '{"active_tasks":[],"discovered_facts":[],"constraints_and_preferences":[],"recent_arc":["Mock LLM summary response"]}',
        consumedIds: ['node-A', 'node-B'],
        type: 'point-in-time',
      }),
    );
  });

  it('should pull previous accumulate snapshot from inbox and append new targets', async () => {
    const env = createMockEnvironment();
    const publishSpy = vi.spyOn(env.inbox, 'publish');
    const drainSpy = vi.spyOn(env.inbox, 'drainConsumed');

    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );

    const nodeA = createDummyNode(
      'ep1',
      NodeType.USER_PROMPT,
      50,
      { payload: { text: 'Already summarized source A' } },
      'node-A',
    );
    const nodeB = createDummyNode(
      'ep1',
      NodeType.AGENT_THOUGHT,
      60,
      { payload: { text: 'Already summarized source B' } },
      'node-B',
    );
    const nodeC = createDummyNode(
      'ep2',
      NodeType.USER_PROMPT,
      50,
      { payload: { text: 'New source turn C' } },
      'node-C',
    );
    const targets = [nodeA, nodeB, nodeC];

    const inboxMessages: InboxMessage[] = [
      {
        id: 'draft-0',
        topic: 'PROPOSED_SNAPSHOT',
        timestamp: Date.now() - 2000,
        payload: {
          consumedIds: ['node-A'],
          newText:
            '{"active_tasks":[],"discovered_facts":["oldest"],"constraints_and_preferences":[],"recent_arc":[]}',
          type: 'accumulate',
        },
      },
      {
        id: 'draft-1',
        topic: 'PROPOSED_SNAPSHOT',
        timestamp: Date.now() - 1000,
        payload: {
          consumedIds: ['node-A', 'node-B'],
          newText:
            '{"active_tasks":[],"discovered_facts":["previous"],"constraints_and_preferences":[],"recent_arc":[]}',
          type: 'accumulate',
          supersedesDraftIds: ['draft-0'],
        },
      },
    ];

    const args = createMockProcessArgs(targets, targets, inboxMessages);

    await worker.process(args);

    // The earlier draft is not removed until the graph processor validates and
    // commits the replacement proposal.
    expect(
      (args.inbox as InboxSnapshotImpl).getConsumedIds().has('draft-1'),
    ).toBe(false);
    expect(
      (args.inbox as InboxSnapshotImpl).getConsumedIds().has('draft-0'),
    ).toBe(false);
    expect(drainSpy).not.toHaveBeenCalled();

    // The new publish names the draft it supersedes and includes ALL live target IDs.
    expect(publishSpy).toHaveBeenCalledWith(
      'PROPOSED_SNAPSHOT',
      expect.objectContaining({
        newText:
          '{"active_tasks":[],"discovered_facts":["previous"],"constraints_and_preferences":[],"recent_arc":["Mock LLM summary response"]}',
        consumedIds: ['node-A', 'node-B', 'node-C'],
        type: 'accumulate',
        supersedesDraftIds: ['draft-0', 'draft-1'],
      }),
    );
    // Verify the LLM was called with the old snapshot provided in the prompt
    expect(env.llmClient.generateJson).toHaveBeenCalledWith(
      expect.objectContaining({
        contents: expect.arrayContaining([
          expect.objectContaining({
            parts: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('CURRENT MASTER STATE'),
              }),
            ]),
          }),
        ]),
      }),
    );
    const generationArgs = vi.mocked(env.llmClient.generateJson).mock
      .calls[0]?.[0];
    const generationPrompt = JSON.stringify(generationArgs);
    expect(generationPrompt).toContain('New source turn C');
    expect(generationPrompt).not.toContain('Already summarized source A');
    expect(generationPrompt).not.toContain('Already summarized source B');
  });

  it('should keep the previous draft when snapshot generation fails', async () => {
    const env = createMockEnvironment();
    vi.spyOn(env.llmClient, 'generateJson').mockRejectedValue(
      new Error('temporary provider failure'),
    );
    const publishSpy = vi.spyOn(env.inbox, 'publish');
    const drainSpy = vi.spyOn(env.inbox, 'drainConsumed');
    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );
    const targets = [
      createDummyNode('ep1', NodeType.USER_PROMPT, 50, {}, 'node-A'),
      createDummyNode('ep1', NodeType.AGENT_THOUGHT, 60, {}, 'node-B'),
      createDummyNode('ep2', NodeType.USER_PROMPT, 50, {}, 'node-C'),
    ];
    const draft: InboxMessage = {
      id: 'draft-safe',
      topic: 'PROPOSED_SNAPSHOT',
      timestamp: Date.now(),
      payload: {
        consumedIds: ['node-A', 'node-B'],
        newText:
          '{"active_tasks":[],"discovered_facts":["previous"],"constraints_and_preferences":[],"recent_arc":[]}',
        type: 'accumulate',
      },
    };
    const args = createMockProcessArgs(targets, targets, [draft]);

    await worker.process(args);

    expect(publishSpy).not.toHaveBeenCalled();
    expect(drainSpy).not.toHaveBeenCalled();
    expect(
      (args.inbox as InboxSnapshotImpl).getConsumedIds().has('draft-safe'),
    ).toBe(false);
  });

  it('should retain a stale draft when its source IDs are no longer in the graph', async () => {
    const env = createMockEnvironment();
    const publishSpy = vi.spyOn(env.inbox, 'publish');
    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );
    const nodeB = createDummyNode(
      'ep1',
      NodeType.USER_PROMPT,
      50,
      {},
      'node-B',
    );
    const nodeC = createDummyNode(
      'ep2',
      NodeType.USER_PROMPT,
      50,
      {},
      'node-C',
    );
    const draft: InboxMessage = {
      id: 'stale-draft',
      topic: 'PROPOSED_SNAPSHOT',
      timestamp: Date.now(),
      payload: {
        consumedIds: ['node-A'],
        newText:
          '{"active_tasks":[],"discovered_facts":["previous"],"constraints_and_preferences":[],"recent_arc":[]}',
        type: 'accumulate',
      },
    };
    const args = createMockProcessArgs([nodeB, nodeC], [nodeB, nodeC], [draft]);

    await worker.process(args);

    expect(env.llmClient.generateJson).not.toHaveBeenCalled();
    expect(publishSpy).not.toHaveBeenCalled();
    expect(
      (args.inbox as InboxSnapshotImpl).getConsumedIds().has('stale-draft'),
    ).toBe(false);
  });

  it('should select the broader draft when accumulated draft timestamps tie', async () => {
    const env = createMockEnvironment();
    const publishSpy = vi.spyOn(env.inbox, 'publish');
    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );
    const targets = [
      createDummyNode('ep1', NodeType.USER_PROMPT, 50, {}, 'node-A'),
      createDummyNode('ep1', NodeType.AGENT_THOUGHT, 60, {}, 'node-B'),
      createDummyNode('ep2', NodeType.USER_PROMPT, 50, {}, 'node-C'),
    ];
    const sameTimestamp = 1_700_000_000_000;
    const smallerDraft: InboxMessage = {
      id: 'draft-small',
      topic: 'PROPOSED_SNAPSHOT',
      timestamp: sameTimestamp,
      payload: {
        consumedIds: ['node-A'],
        newText:
          '{"active_tasks":[],"discovered_facts":["small"],"constraints_and_preferences":[],"recent_arc":[]}',
        type: 'accumulate',
      },
    };
    const largerDraft: InboxMessage = {
      id: 'draft-large',
      topic: 'PROPOSED_SNAPSHOT',
      timestamp: sameTimestamp,
      payload: {
        consumedIds: ['node-A', 'node-B'],
        newText:
          '{"active_tasks":[],"discovered_facts":["large"],"constraints_and_preferences":[],"recent_arc":[]}',
        type: 'accumulate',
        supersedesDraftIds: ['draft-small'],
      },
    };
    const args = createMockProcessArgs(targets, targets, [
      smallerDraft,
      largerDraft,
    ]);

    await worker.process(args);

    expect(publishSpy).toHaveBeenCalledWith(
      'PROPOSED_SNAPSHOT',
      expect.objectContaining({
        consumedIds: ['node-A', 'node-B', 'node-C'],
        supersedesDraftIds: ['draft-small', 'draft-large'],
      }),
    );
  });

  it('should ignore empty targets', async () => {
    const env = createMockEnvironment();
    const publishSpy = vi.spyOn(env.inbox, 'publish');
    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );

    await worker.process(createMockProcessArgs([], [], []));

    expect(env.llmClient.generateContent).not.toHaveBeenCalled();
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('should use Global Lookback to find an existing snapshot in the graph when inbox is empty', async () => {
    const env = createMockEnvironment();
    const publishSpy = vi.spyOn(env.inbox, 'publish');

    const worker = createStateSnapshotAsyncProcessor(
      'StateSnapshotAsyncProcessor',
      env,
      { type: 'accumulate' },
    );

    // Create an old snapshot with existing JSON state
    const oldStateJson = JSON.stringify({
      discovered_facts: ['Global Lookback Async Works!'],
    });
    const oldSnapshot = createDummyNode(
      'ep1',
      NodeType.SNAPSHOT,
      10,
      {
        payload: { text: oldStateJson },
        abstractsIds: ['archived-user', 'archived-model'],
      },
      'old-snap',
    );
    const nodeC = createDummyNode(
      'ep2',
      NodeType.USER_PROMPT,
      50,
      {},
      'node-C',
    );

    const targets = [oldSnapshot, nodeC];
    const args = createMockProcessArgs(targets, targets, []); // Empty inbox!

    await worker.process(args);

    expect(env.llmClient.generateJson).toHaveBeenCalledWith(
      expect.objectContaining({
        contents: expect.arrayContaining([
          expect.objectContaining({
            parts: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Global Lookback Async Works!'),
              }),
            ]),
          }),
        ]),
      }),
    );
    expect(publishSpy).toHaveBeenCalledWith(
      'PROPOSED_SNAPSHOT',
      expect.objectContaining({
        consumedIds: ['old-snap', 'node-C'],
      }),
    );
  });
});
