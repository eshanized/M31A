import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { glob } from 'glob';
import { load } from 'js-yaml';
import { debugLogger } from '../utils/debugLogger.js';
import { coreEvents } from '../utils/events.js';
import { readFileWithEncoding } from '../utils/fileUtils.js';

/**
 * Represents the definition of an Agent Skill.
 */
export interface SkillDefinition {
  /** The unique name of the skill. */
  name: string;
  /** A concise description of what the skill does. */
  description: string;
  /** The absolute path to the skill's source file on disk. */
  location: string;
  /** The core logic/instructions of the skill. */
  body: string;
  /** Whether the skill is currently disabled. */
  disabled?: boolean;
  /** Whether the skill is a built-in skill. */
  isBuiltin?: boolean;
  /**
   * Optional applicability tags from frontmatter (`applicability:`),
   * normalized to lowercase kebab-case tokens, e.g. `["next", "frontend",
   * "accessibility"]`. Used for project/task-aware matching; absent on
   * legacy skills, which remain fully compatible.
   */
  applicability?: string[];
}

const MAX_APPLICABILITY_TAGS = 32;

/** Normalize raw frontmatter applicability (list or comma string) to safe tags. */
export function normalizeApplicability(input: unknown): string[] | undefined {
  let raw: string[] = [];
  if (Array.isArray(input)) {
    raw = input.filter((v): v is string => typeof v === 'string');
  } else if (typeof input === 'string') {
    raw = input.split(',');
  } else {
    return undefined;
  }
  const seen = new Set<string>();
  for (const value of raw) {
    const tag = value
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, '-');
    if (/^[a-z][a-z0-9-]*$/.test(tag) && tag.length <= 32) {
      seen.add(tag);
    }
    if (seen.size >= MAX_APPLICABILITY_TAGS) break;
  }
  return seen.size > 0 ? [...seen].sort() : undefined;
}

export const FRONTMATTER_REGEX =
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/;

/**
 * Parses frontmatter content using YAML with a fallback to simple key-value parsing.
 * This handles cases where description contains colons that would break YAML parsing.
 */
export function parseFrontmatter(
  content: string,
): { name: string; description: string; applicability?: string[] } | null {
  try {
    const parsed = load(content);
    if (parsed && typeof parsed === 'object') {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const { name, description, applicability } = parsed as Record<
        string,
        unknown
      >;
      if (typeof name === 'string' && typeof description === 'string') {
        const normalized = normalizeApplicability(applicability);
        return normalized
          ? { name, description, applicability: normalized }
          : { name, description };
      }
    }
  } catch (yamlError) {
    debugLogger.debug(
      'YAML frontmatter parsing failed, falling back to simple parser:',
      yamlError,
    );
  }

  return parseSimpleFrontmatter(content);
}

function stripOuterQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Simple frontmatter parser that extracts name and description fields.
 * Handles cases where values contain colons that would break YAML parsing.
 */
function parseSimpleFrontmatter(
  content: string,
): { name: string; description: string; applicability?: string[] } | null {
  const lines = content.split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;
  let applicability: string[] | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Match "name:" at the start of the line (optional whitespace)
    const namePrefixMatch = line.match(/^[ \t]*name[ \t]*:/i);
    if (namePrefixMatch) {
      name = stripOuterQuotes(line.slice(namePrefixMatch[0].length).trim());
      continue;
    }

    // Match "description:" at the start of the line (optional whitespace)
    const descPrefixMatch = line.match(/^([ \t]*)description[ \t]*:/i);
    if (descPrefixMatch) {
      const descIndent = descPrefixMatch[1].length;
      const firstLine = line.slice(descPrefixMatch[0].length).trim();
      const descLines = /^[>|][-+]?$/.test(firstLine) ? [] : [firstLine];

      // Check for multi-line description (continuation lines)
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        const nextIndent = nextLine.length - nextLine.trimStart().length;
        const isNonEmpty = nextIndent < nextLine.length;
        const isKnownKey =
          /^[ \t]*(?:name|description|applicability)[ \t]*:/i.test(nextLine);
        const isComment = /^[ \t]*#/.test(nextLine);
        const isOtherKeyAtOrAboveDescIndent =
          nextIndent <= descIndent &&
          /^[ \t]*[a-zA-Z0-9_-]+[ \t]*:/.test(nextLine);

        if (
          isNonEmpty &&
          !isKnownKey &&
          !isComment &&
          !isOtherKeyAtOrAboveDescIndent
        ) {
          descLines.push(nextLine.trim());
          i++;
        } else {
          break;
        }
      }

      description = stripOuterQuotes(descLines.filter(Boolean).join(' '));
      continue;
    }

    // Match "applicability:" inline list or block list.
    const appPrefixMatch = line.match(/^[ \t]*applicability[ \t]*:/i);
    if (appPrefixMatch) {
      const inline = line.slice(appPrefixMatch[0].length).trim();
      const items: string[] = [];
      if (inline) {
        items.push(
          ...inline
            .replace(/^\[/, '')
            .replace(/\]$/, '')
            .split(',')
            .map((v) => stripOuterQuotes(v.trim()))
            .filter(Boolean),
        );
      }
      while (i + 1 < lines.length) {
        // Parse block-list items manually (no regex): optional indent,
        // '-', at least one space/tab, then the trimmed item text.
        const stripped = lines[i + 1].trimStart();
        if (!stripped.startsWith('-')) break;
        const afterDash = stripped.slice(1);
        if (!afterDash.startsWith(' ') && !afterDash.startsWith('\t')) break;
        const item = afterDash.trim();
        if (!item) break;
        items.push(stripOuterQuotes(item));
        i++;
      }
      applicability = normalizeApplicability(items);
      continue;
    }
  }

  if (name !== undefined && description !== undefined) {
    return applicability
      ? { name, description, applicability }
      : { name, description };
  }
  return null;
}

/**
 * Discovers and loads all skills in the provided directory.
 */
export async function loadSkillsFromDir(
  dir: string,
): Promise<SkillDefinition[]> {
  const discoveredSkills: SkillDefinition[] = [];

  try {
    const absoluteSearchPath = path.resolve(dir);
    const stats = await fs.stat(absoluteSearchPath).catch(() => null);
    if (!stats || !stats.isDirectory()) {
      return [];
    }

    const pattern = ['SKILL.md', '*/SKILL.md'];
    const skillFiles = await glob(pattern, {
      cwd: absoluteSearchPath,
      absolute: true,
      nodir: true,
      ignore: ['**/node_modules/**', '**/.git/**'],
    });

    for (const skillFile of skillFiles) {
      const metadata = await loadSkillFromFile(skillFile);
      if (metadata) {
        discoveredSkills.push(metadata);
      }
    }

    if (discoveredSkills.length === 0) {
      const files = await fs.readdir(absoluteSearchPath);
      if (files.length > 0) {
        debugLogger.debug(
          `Failed to load skills from ${absoluteSearchPath}. The directory is not empty but no valid skills were discovered. Please ensure SKILL.md files are present in subdirectories and have valid frontmatter.`,
        );
      }
    }
  } catch (error) {
    coreEvents.emitFeedback(
      'warning',
      `Error discovering skills in ${dir}:`,
      error,
    );
  }

  return discoveredSkills;
}

/**
 * Loads a single skill from a SKILL.md file.
 */
export async function loadSkillFromFile(
  filePath: string,
): Promise<SkillDefinition | null> {
  try {
    const content = await readFileWithEncoding(filePath);
    const match = content.match(FRONTMATTER_REGEX);
    if (!match) {
      return null;
    }

    const frontmatter = parseFrontmatter(match[1]);
    if (!frontmatter) {
      return null;
    }

    // Sanitize name for use as a filename/directory name (e.g. replace ':' with '-')
    const sanitizedName = frontmatter.name.replace(/[:\\/<>*?"|]/g, '-');

    return {
      name: sanitizedName,
      description: frontmatter.description,
      location: filePath,
      body: match[2]?.trim() ?? '',
      applicability: frontmatter.applicability,
    };
  } catch (error) {
    debugLogger.log(`Error parsing skill file ${filePath}:`, error);
    return null;
  }
}
