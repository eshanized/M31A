import { describe, expect } from 'vitest';
import { evalTest } from './test-helper.js';

describe('Internal documentation lookup', () => {
  evalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'uses internal docs to answer M31A documentation questions',
    prompt:
      'Use the project documentation to explain how to create a custom subagent in M31A.',
    timeout: 60000,
    assert: async (rig) => {
      const toolLogs = rig.readToolLogs();
      const toolCallIndex = toolLogs.findIndex(
        (log) => log.toolRequest.name === 'get_internal_docs',
      );

      expect(toolCallIndex).toBeGreaterThan(-1);
      expect(toolCallIndex).toBeLessThan(5);
    },
  });
});
