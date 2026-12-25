import { createHash } from 'node:crypto';

/**
 * Derives a stable, deterministic ID from a list of source IDs.
 * Used for synthetic turns like summaries to ensure that re-summarizing the same
 * content produces a consistent identity.
 */
export function deriveStableId(sourceIds: string[]): string {
  const sortedIds = [...sourceIds].sort();
  // Length-prefix each element so concatenation cannot alias across
  // separator-containing IDs (e.g. ["a|b","c"] vs ["a","b|c"]).
  const canonical = sortedIds.map((id) => `${id.length}:${id}`).join('|');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}
