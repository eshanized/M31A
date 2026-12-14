import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { generateSettingsSchema } from './generate-settings-schema.js';
import {
  escapeBackticks,
  injectBetweenMarkers,
  normalizeForCompare,
} from './utils/autogen.js';

const START_MARKER = '<!-- SETTINGS-AUTOGEN:START -->';
const END_MARKER = '<!-- SETTINGS-AUTOGEN:END -->';
const MANUAL_TOP_LEVEL = new Set(['$schema', 'mcpServers', 'telemetry']);

interface SchemaNode {
  type?: string | string[];
  properties?: Record<string, SchemaNode>;
  default?: unknown;
  enum?: unknown[];
  markdownDescription?: string;
  $ref?: string;
}

interface IndexEntry {
  path: string;
  type: string;
  defaultValue: string;
  requiresRestart: boolean;
}

const LOCALES = ['en', 'bn', 'hi'] as const;
const TABLE_HEADERS: Record<(typeof LOCALES)[number], string[]> = {
  en: ['Setting path', 'Type', 'Default', 'Restart required'],
  bn: ['সেটিংস পাথ', 'ধরন', 'ডিফল্ট', 'রিস্টার্ট প্রয়োজন'],
  hi: ['Setting path', 'प्रकार', 'डिफ़ॉल्ट', 'रिस्टार्ट आवश्यक'],
};
const RESTART_LABELS: Record<(typeof LOCALES)[number], [string, string]> = {
  en: ['Yes', 'No'],
  bn: ['হ্যাঁ', 'না'],
  hi: ['हाँ', 'नहीं'],
};

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const checkOnly = argv.includes('--check');
  await generateSettingsSchema({ checkOnly });

  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const schemaPath = path.join(repoRoot, 'schemas', 'settings.schema.json');
  const schema = JSON.parse(await readFile(schemaPath, 'utf8')) as {
    properties?: Record<string, SchemaNode>;
  };
  const entries = collectIndexEntries(schema.properties ?? {});

  for (const locale of LOCALES) {
    const filePath = path.join(
      repoRoot,
      'docs',
      'content',
      locale,
      '6.reference',
      'settings.md',
    );
    await updateLocaleFile(filePath, entries, locale, checkOnly);
  }
}

function collectIndexEntries(
  properties: Record<string, SchemaNode>,
): IndexEntry[] {
  const entries: IndexEntry[] = [];
  const visit = (
    current: Record<string, SchemaNode>,
    segments: string[],
  ): void => {
    for (const [key, definition] of Object.entries(current)) {
      if (segments.length === 0 && MANUAL_TOP_LEVEL.has(key)) continue;
      const nextSegments = [...segments, key];

      if (
        definition.type === 'object' &&
        definition.properties &&
        Object.keys(definition.properties).length > 0
      ) {
        visit(definition.properties, nextSegments);
        continue;
      }

      entries.push({
        path: nextSegments.join('.'),
        type: formatType(definition),
        defaultValue: formatDefaultValue(definition.default),
        requiresRestart: /Requires restart:\s*yes/i.test(
          definition.markdownDescription ?? '',
        ),
      });
    }
  };
  visit(properties, []);
  return entries;
}

function formatType(definition: SchemaNode): string {
  if (definition.$ref?.endsWith('/StringOrStringArray')) {
    return 'string | string[]';
  }
  if (definition.$ref?.endsWith('/BooleanOrString')) {
    return 'boolean | string';
  }
  if (Array.isArray(definition.enum)) return 'enum';
  if (Array.isArray(definition.type)) return definition.type.join(' | ');
  return definition.type ?? 'unknown';
}

function formatDefaultValue(value: unknown): string {
  if (value === undefined) return 'unset';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2).replace(/\s+/g, ' ').trim();
    } catch {
      return '[object Object]';
    }
  }
  return String(value);
}

function renderIndex(
  entries: IndexEntry[],
  locale: (typeof LOCALES)[number],
): string {
  const [yes, no] = RESTART_LABELS[locale];
  const lines = [
    '| ' + TABLE_HEADERS[locale].join(' | ') + ' |',
    '| --- | --- | --- | --- |',
  ];
  for (const entry of entries) {
    lines.push(
      '| `' +
        entry.path +
        '` | `' +
        entry.type +
        '` | `' +
        escapeBackticks(entry.defaultValue.replace(/\|/g, '\\|')) +
        '` | ' +
        (entry.requiresRestart ? yes : no) +
        ' |',
    );
  }
  return lines.join('\n');
}

async function updateLocaleFile(
  filePath: string,
  entries: IndexEntry[],
  locale: (typeof LOCALES)[number],
  checkOnly: boolean,
): Promise<void> {
  const current = await readFile(filePath, 'utf8');
  const updated = injectBetweenMarkers({
    document: current,
    startMarker: START_MARKER,
    endMarker: END_MARKER,
    newContent: renderIndex(entries, locale),
    paddingBefore: '\n',
    paddingAfter: '\n',
  });
  if (normalizeForCompare(current) === normalizeForCompare(updated)) return;

  if (checkOnly) {
    throw new Error(
      path.relative(process.cwd(), filePath) +
        ' is out of date. Run `npm run docs:settings`.',
    );
  }
  await writeFile(filePath, updated, 'utf8');
}

if (process.argv[1]) {
  const entryUrl = pathToFileURL(path.resolve(process.argv[1])).href;
  if (entryUrl === import.meta.url) await main();
}
