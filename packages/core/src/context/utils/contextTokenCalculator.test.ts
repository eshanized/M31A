import { describe, it, expect } from 'vitest';
import { StaticTokenCalculator } from './contextTokenCalculator.js';
import { createDummyNode } from '../testing/contextTestUtils.js';
import { MSG_OVERHEAD_TOKENS } from '../../utils/tokenCalculation.js';
import { NodeType } from '../graph/types.js';

describe('ContextTokenCalculator', () => {
  const charsPerToken = 1; // Simplifies math for text nodes in tests
  const calculator = new StaticTokenCalculator(charsPerToken);

  it('should include structural overhead for each unique turn', () => {
    const turn1Id = 'turn-1';
    const turn2Id = 'turn-2';

    const node1 = createDummyNode(turn1Id, NodeType.USER_PROMPT);
    const node2 = createDummyNode(turn1Id, NodeType.USER_PROMPT); // Same turn
    const node3 = createDummyNode(turn2Id, NodeType.AGENT_THOUGHT); // Different turn

    const nodes = [node1, node2, node3];

    // Estimated tokens (using charsPerToken = 1):
    // node1: 17 chars / 1 = 17 tokens
    // node2: 17 chars / 1 = 17 tokens
    // node3: 19 chars / 1 = 19 tokens
    // Turn 1 overhead: 5 tokens
    // Turn 2 overhead: 5 tokens
    // Total: 17 + 17 + 19 + 5 + 5 = 63

    const total = calculator.calculateConcreteListTokens(nodes);
    expect(total).toBe(63);
  });

  it('should handle categorical breakdown with overhead', () => {
    const turn1Id = 'turn-1';
    const node = createDummyNode(turn1Id, NodeType.USER_PROMPT);

    const breakdown = calculator.calculateTokenBreakdown([node]);

    expect(breakdown.overhead).toBe(MSG_OVERHEAD_TOKENS);
    expect(breakdown.total).toBe(
      calculator.getTokenCost(node) + MSG_OVERHEAD_TOKENS,
    );
  });

  it('should not double-count overhead for duplicate turn IDs in separate nodes', () => {
    const turn1Id = 'turn-1';
    const node1 = createDummyNode(turn1Id, NodeType.USER_PROMPT);
    const node2 = createDummyNode(turn1Id, NodeType.USER_PROMPT);

    const total = calculator.calculateConcreteListTokens([node1, node2]);

    // cost(node1) + cost(node2) + 1 * overhead
    const expected =
      calculator.getTokenCost(node1) +
      calculator.getTokenCost(node2) +
      MSG_OVERHEAD_TOKENS;
    expect(total).toBe(expected);
  });

  it('uses the same ASCII/non-ASCII weighting for strings as for parts', () => {
    const calculator4 = new StaticTokenCalculator(4);
    expect(calculator4.estimateTokensForString('a'.repeat(400))).toBe(100);
    expect(calculator4.estimateTokensForString('漢'.repeat(100))).toBe(150);
  });
});
