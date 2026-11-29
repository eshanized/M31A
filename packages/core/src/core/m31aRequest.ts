import { type PartListUnion } from '@m31a/genai';
import { partToString } from '../utils/partUtils.js';

/**
 * Represents a request to be sent to the M31A API.
 * For now, it's an alias to PartListUnion as the primary content.
 * This can be expanded later to include other request parameters.
 */
export type M31aCodeRequest = PartListUnion;

export function partListUnionToString(value: PartListUnion): string {
  return partToString(value, { verbose: true });
}
