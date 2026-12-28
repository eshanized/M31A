import { isRecord } from './markdownUtils.js';

interface JsonSchemaLike {
  type?: unknown;
  items?: unknown;
  [key: string]: unknown;
}

/**
 * Normalizes sloppy model-generated tool arguments before schema validation.
 *
 * The schema advertised to the model stays strict; this coercion happens only
 * on the execution path. Supported normalizations mirror Cline's tool contract:
 * camelCase `filePath` alias, numeric strings for numeric fields, boolean
 * strings, primitive strings for string fields, and a single value for arrays
 * of primitives. When nothing needs normalizing, the original object is
 * returned unchanged so tools that mutate their params keep their identity.
 */
export function normalizeToolParams<T extends object>(
  params: T,
  schema: unknown,
): T {
  if (!isRecord(params) || !isRecord(schema)) return params;
  const properties = schema['properties'];
  if (!isRecord(properties)) return params;

  const normalized: Record<string, unknown> = { ...params };
  let changed = false;

  if (
    'file_path' in properties &&
    (!('file_path' in normalized) || normalized['file_path'] === undefined) &&
    'filePath' in normalized
  ) {
    normalized['file_path'] = normalized['filePath'];
    delete normalized['filePath'];
    changed = true;
  }

  for (const [key, rawProperty] of Object.entries(properties)) {
    if (!isRecord(rawProperty) || !(key in normalized)) continue;
    const property = rawProperty as JsonSchemaLike;
    const value = normalized[key];

    if (property.type === 'number' || property.type === 'integer') {
      if (
        typeof value === 'string' &&
        value.trim() !== '' &&
        Number.isFinite(Number(value))
      ) {
        normalized[key] = Number(value);
        changed = true;
      }
      continue;
    }
    if (property.type === 'boolean') {
      if (value === 'true' || value === 'false') {
        normalized[key] = value === 'true';
        changed = true;
      }
      continue;
    }
    if (property.type === 'string') {
      if (typeof value === 'number' || typeof value === 'boolean') {
        normalized[key] = String(value);
        changed = true;
      }
      continue;
    }
    if (property.type === 'array' && isRecord(property.items)) {
      const items = property.items as JsonSchemaLike;
      const primitiveItems =
        items.type === 'string' ||
        items.type === 'number' ||
        items.type === 'integer' ||
        items.type === 'boolean';
      if (!primitiveItems) continue;

      if (
        typeof value === 'string' ||
        (typeof value === 'number' &&
          (items.type === 'number' || items.type === 'integer')) ||
        (typeof value === 'boolean' && items.type === 'boolean')
      ) {
        normalized[key] = [value];
        changed = true;
      }
      if (Array.isArray(normalized[key])) {
        const arrayValue: unknown[] = normalized[key] as unknown[];
        if (items.type === 'number' || items.type === 'integer') {
          const coerced = arrayValue.map((item: unknown) =>
            typeof item === 'string' &&
            item.trim() !== '' &&
            Number.isFinite(Number(item))
              ? Number(item)
              : item,
          );
          if (coerced.some((item, index) => item !== arrayValue[index])) {
            normalized[key] = coerced;
            changed = true;
          }
        }
      }
    }
  }

  if (!changed) return params;
  // The schema guarantees the normalized shape matches the declared params.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return normalized as T;
}
