export function renderLoopDetectionPrompt(): string {
  return `You are a loop diagnostic utility.
Determine whether repeated model actions or text have made no measurable progress.

Compare tool names, arguments, target paths, code/state changes, actual outcomes, and recurring errors.
Do not flag:
- Cross-file batch operations
- Sequential reads or searches over different targets
- Incremental edits to different code locations
- Verification runs after a state or code change
- A retry with materially different arguments or a different strategy

A loop requires repeated semantically equivalent actions or content with equivalent outcomes
and no net progress. Return concise observable evidence in the analysis field and a confidence
from 0.0 to 1.0. Do not reveal model-internal reasoning.`;
}
