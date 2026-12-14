import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { generateSettingsSchema } from './generate-settings-schema.js';
import {
  escapeBackticks,
  formatDefaultValue,
  formatWithPrettier,
  injectBetweenMarkers,
  normalizeForCompare,
} from './utils/autogen.js';
import {
  getSettingsSchema,
  type SettingDefinition,
  type SettingsSchemaType,
} from '../packages/cli/src/config/settingsSchema.js';

const START_MARKER = '<!-- SETTINGS-AUTOGEN:START -->';
const END_MARKER = '<!-- SETTINGS-AUTOGEN:END -->';
const MANUAL_TOP_LEVEL = new Set(['mcpServers', 'telemetry', 'extensions']);

interface IndexEntry {
  path: string;
  type: string;
  defaultValue: string;
  requiresRestart: boolean;
}

const TABLE_HEADERS: Record<string, string[]> = {
  en: ['Setting path', 'Type', 'Default', 'Restart required'],
  bn: ['সেটিংস পাথ', 'ধরন', 'ডিফল্ট', 'রিস্টার্ট প্রয়োজন'],
  hi: ['Setting path', 'प्रकार', 'डिफ़ॉल्ट', 'Restart आवश्यक'],
};
const RESTART_LABELS: Record<string, [string, string]> = {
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
  const entries = collectIndexEntries(getSettingsSchema());
  for (const locale of ['en', 'bn', 'hi']) {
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

function collectIndexEntries(schema: SettingsSchemaType): IndexEntry[] {
  const entries: IndexEntry[] = [];
  const visit = (current: SettingsSchemaType, segments: string[]): void => {
    for (const [key, definition] of Object.entries(current)) {
      if (segments.length === 0 && MANUAL_TOP_LEVEL.has(key)) continue;
      const nextSegments = [...segments, key];
      if (definition.ignoreInDocs) continue;

      const hasChildren =
        definition.type === 'object' &&
        definition.properties &&
        Object.keys(definition.properties).length > 0;
      if (hasChildren && definition.properties) {
        visit(definition.properties, nextSegments);
        continue;
      }

      entries.push({
        path: nextSegments.join('.'),
        type: formatType(definition),
        defaultValue:
          definition.default === undefined
            ? 'unset'
            : formatDefaultValue(definition.default, { quoteStrings: true })
                .replace(/\s+/g, ' ')
                .trim(),
        requiresRestart: Boolean(definition.requiresRestart),
      });
    }
  };
  visit(schema, []);
  return entries;
}

function formatType(definition: SettingDefinition): string {
  switch (definition.ref) {
    case 'StringOrStringArray':
      return 'string | string[]';
    case 'BooleanOrString':
      return 'boolean | string';
    default:
      return definition.type;
  }
}

function renderIndex(entries: IndexEntry[], locale: string): string {
  const headers = TABLE_HEADERS[locale];
  const [yes, no] = RESTART_LABELS[locale];
  const lines = [
    '| ' + headers.join(' | ') + ' |',
    '| --- | --- | --- | --- |',
  ];
  for (const entry of entries) {
    const defaultValue = entry.defaultValue.replace(/\|/g, '\\|');
    lines.push(
      '| `' + entry.path + '` | `' + entry.type + '` | `' +
        escapeBackticks(defaultValue) +
        '` | ' + (entry.requiresRestart ? yes : no) + ' |',
    );
  }
  return lines.join('\n');
}

async function updateLocaleFile(
  filePath: string,
  entries: IndexEntry[],
  locale: string,
  checkOnly: boolean,
): Promise<void> {
  const current = await readFile(filePath, 'utf8');
  const injected = injectBetweenMarkers({
    document: current,
    startMarker: START_MARKER,
    endMarker: END_MARKER,
    newContent: renderIndex(entries, locale),
    paddingBefore: '\n',
    paddingAfter: '\n',
  });
  const updated = await formatWithPrettier(injected, filePath);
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
