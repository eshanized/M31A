import { createHash } from 'node:crypto';

/**
 * Derives a stable, deterministic ID from a list of source IDs.
 * Used for synthetic turns like summaries to ensure that re-summarizing the same
 * content produces a consistent identity.
 */
export function deriveStableId(sourceIds: string[]): string {
  const sortedIds = [...sourceIds].sort();
  // Preserve legacy IDs for separator-free inputs. Only apply length-prefixing
  // when an element contains the delimiter, closing the
  // ["a|b","c"] vs ["a","b|c"] alias without changing existing stable IDs.
  const canonical = sortedIds.some((id) => id.includes('|'))
    ? sortedIds.map((id) => `${id.length}:${id}`).join('|')
    : sortedIds.join('|');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}
