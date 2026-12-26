/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import toml from '@iarna/toml';
import { z } from 'zod';
import {
  analyzeVerificationCommand,
  type VerificationCategory,
} from '../services/taskShellPolicy.js';
import {
  VERIFICATION_RECIPE_FILENAME,
  VERIFICATION_RECIPE_SCHEMA_VERSION,
  type VerificationCommandOverride,
  type VerificationConfidence,
  type VerificationDiscoveryOptions,
  type VerificationFramework,
  type VerificationProvenance,
  type VerificationRecipe,
  type VerificationRecipeCommand,
} from './types.js';

const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
const MAX_RECIPE_COMMANDS = 24;

const RecipeCategorySchema = z.enum([
  'test',
  'build',
  'typecheck',
  'lint',
  'check',
]);

const RecipeFrameworkSchema = z
  .enum([
    'vitest',
    'jest',
    'pytest',
    'go-test',
    'cargo-test',
    'tsc',
    'eslint',
    'ruff',
    'generic',
    'unknown',
  ])
  .optional();

const RecipeFileCommandSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  category: RecipeCategorySchema,
  command: z.string().min(1).max(500),
  cwd: z.string().min(1).max(200).optional(),
  framework: RecipeFrameworkSchema,
  notes: z.string().max(300).optional(),
});

export const VerificationRecipeFileSchema = z.object({
  schemaVersion: z.literal(VERIFICATION_RECIPE_SCHEMA_VERSION).default(1),
  packageManager: z.string().min(1).max(32).optional(),
  commands: z.array(RecipeFileCommandSchema).max(MAX_RECIPE_COMMANDS),
});

const NODE_LOCKFILES: ReadonlyArray<readonly [string, string]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

function canonicalRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

function isPathWithin(rootReal: string, candidate: string): boolean {
  const rel = path.relative(rootReal, candidate);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function hasSymlinkComponent(rootReal: string, candidate: string): boolean {
  const rel = path.relative(rootReal, candidate);
  if (rel === '') return false;
  let current = rootReal;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function readTextSafe(
  rootReal: string,
  relPath: string,
  maxBytes: number,
  onTruncate: () => void,
): string | null {
  const baseName = path.basename(relPath);
  if (baseName.startsWith('.env')) return null;
  const absPath = path.resolve(rootReal, relPath);
  if (!isPathWithin(rootReal, absPath)) return null;
  if (hasSymlinkComponent(rootReal, absPath)) return null;
  try {
    const stat = fs.lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (stat.size > maxBytes) {
      onTruncate();
      return null;
    }
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function fileExistsSafe(rootReal: string, relPath: string): boolean {
  const absPath = path.resolve(rootReal, relPath);
  if (!isPathWithin(rootReal, absPath)) return false;
  if (hasSymlinkComponent(rootReal, absPath)) return false;
  try {
    const stat = fs.lstatSync(absPath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function inferFrameworkFromCommand(
  command: string,
  scriptBody?: string,
): VerificationFramework {
  const combined = `${command} ${scriptBody ?? ''}`.toLowerCase();
  if (/\bvitest\b/.test(combined)) return 'vitest';
  if (/\bjest\b/.test(combined)) return 'jest';
  if (/\bpytest\b/.test(combined)) return 'pytest';
  if (/\bgo\s+test\b/.test(combined)) return 'go-test';
  if (/\bcargo\s+test\b/.test(combined)) return 'cargo-test';
  if (/\btsc\b|\btypecheck\b|\btype-check\b/.test(combined)) return 'tsc';
  if (/\beslint\b/.test(combined)) return 'eslint';
  if (/\bruff\b/.test(combined)) return 'ruff';
  return 'unknown';
}

function formatPmScriptCommand(pm: string, scriptName: string): string {
  if (scriptName === 'test') {
    return pm === 'npm' ? 'npm test' : `${pm} test`;
  }
  if (pm === 'yarn') return `yarn ${scriptName}`;
  if (pm === 'pnpm') return `pnpm run ${scriptName}`;
  if (pm === 'bun') return `bun run ${scriptName}`;
  return `npm run ${scriptName}`;
}

function classifyPackageScript(
  name: string,
  body: string,
): VerificationCategory | undefined {
  const lower = name.toLowerCase();
  if (lower === 'test' || lower === 'test:unit' || lower === 'unit') {
    return 'test';
  }
  if (lower === 'typecheck' || lower === 'type-check' || lower === 'tsc') {
    return 'typecheck';
  }
  if (lower === 'lint' || lower === 'eslint') {
    return 'lint';
  }
  if (lower === 'build' || lower === 'compile') {
    return 'build';
  }
  if (lower === 'check' || lower === 'verify' || lower === 'preflight') {
    return 'check';
  }
  // Never promote non-terminating watch/dev scripts.
  if (
    lower === 'dev' ||
    lower === 'start' ||
    lower === 'watch' ||
    /\b(dev|serve|watch)\b/.test(lower)
  ) {
    return undefined;
  }
  if (lower.startsWith('test:') && !/\bwatch\b/.test(body.toLowerCase())) {
    return 'test';
  }
  if (lower.startsWith('lint:')) {
    return 'lint';
  }
  if (lower.startsWith('build:')) {
    return 'build';
  }
  if (lower.startsWith('typecheck:') || lower.startsWith('type-check:')) {
    return 'typecheck';
  }
  if (lower.startsWith('check:')) {
    return 'check';
  }
  return undefined;
}

function isPrimaryScriptName(
  name: string,
  category: VerificationCategory,
): boolean {
  const lower = name.toLowerCase();
  if (category === 'test') return lower === 'test';
  if (category === 'build') return lower === 'build';
  if (category === 'typecheck') {
    return lower === 'typecheck' || lower === 'type-check';
  }
  if (category === 'lint') return lower === 'lint';
  return lower === 'check' || lower === 'verify';
}

function detectNodePackageManager(
  rootReal: string,
  pkg: Record<string, unknown> | null,
  ambiguities: string[],
): string {
  const lockfileMatches: string[] = [];
  for (const [file, pm] of NODE_LOCKFILES) {
    if (fileExistsSafe(rootReal, file)) {
      lockfileMatches.push(pm);
    }
  }
  if (lockfileMatches.length > 1) {
    ambiguities.push(
      `Multiple Node lockfiles detected (${lockfileMatches.join(', ')}); preferring ${lockfileMatches[0]}.`,
    );
  }
  const rawPm = pkg ? pkg['packageManager'] : undefined;
  const declared = isNonEmptyString(rawPm)
    ? rawPm.split('@')[0]?.trim().toLowerCase()
    : undefined;
  if (declared && ['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) {
    if (lockfileMatches.length > 0 && lockfileMatches[0] !== declared) {
      ambiguities.push(
        `package.json packageManager "${declared}" differs from lockfile "${lockfileMatches[0]}".`,
      );
    }
    return declared;
  }
  return lockfileMatches[0] ?? 'npm';
}

function parseRecipeFile(
  rootReal: string,
  maxBytes: number,
  ambiguities: string[],
  onTruncate: () => void,
): { commands: VerificationRecipeCommand[]; packageManager?: string } {
  const text = readTextSafe(
    rootReal,
    VERIFICATION_RECIPE_FILENAME,
    maxBytes,
    onTruncate,
  );
  if (!text) return { commands: [] };
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = VerificationRecipeFileSchema.safeParse(raw);
    if (!parsed.success) {
      ambiguities.push(
        `Ignored invalid ${VERIFICATION_RECIPE_FILENAME}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}.`,
      );
      return { commands: [] };
    }
    const commands: VerificationRecipeCommand[] = parsed.data.commands.map(
      (entry, idx) => ({
        id: entry.id ?? `${entry.category}:${idx + 1}`,
        category: entry.category,
        command: entry.command.trim(),
        cwd: entry.cwd ?? '.',
        packageManager: parsed.data.packageManager,
        framework: entry.framework ?? inferFrameworkFromCommand(entry.command),
        source: `${VERIFICATION_RECIPE_FILENAME}#commands[${idx}]`,
        provenance: 'recipe-file' as VerificationProvenance,
        confidence: 'high' as VerificationConfidence,
        notes: entry.notes,
      }),
    );
    return { commands, packageManager: parsed.data.packageManager };
  } catch (error) {
    ambiguities.push(
      `Failed to parse ${VERIFICATION_RECIPE_FILENAME}: ${error instanceof Error ? error.message : String(error)}.`,
    );
    return { commands: [] };
  }
}

function discoverPackageJsonCommands(
  rootReal: string,
  maxBytes: number,
  ambiguities: string[],
  onTruncate: () => void,
): { commands: VerificationRecipeCommand[]; packageManager?: string } {
  const text = readTextSafe(rootReal, 'package.json', maxBytes, onTruncate);
  if (!text) return { commands: [] };
  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return { commands: [] };
    pkg = parsed;
  } catch {
    ambiguities.push('Could not parse package.json as JSON.');
    return { commands: [] };
  }

  const pm = detectNodePackageManager(rootReal, pkg, ambiguities);
  const scripts = isRecord(pkg['scripts']) ? pkg['scripts'] : undefined;
  if (!scripts) return { commands: [], packageManager: pm };

  const primaryByCategory = new Map<
    VerificationCategory,
    VerificationRecipeCommand
  >();
  const secondary: VerificationRecipeCommand[] = [];

  for (const [scriptName, rawBody] of Object.entries(scripts)) {
    if (typeof rawBody !== 'string' || !rawBody.trim()) continue;
    const category = classifyPackageScript(scriptName, rawBody);
    if (!category) continue;
    const command = formatPmScriptCommand(pm, scriptName);
    const entry: VerificationRecipeCommand = {
      id: scriptName,
      category,
      command,
      cwd: '.',
      packageManager: pm,
      framework: inferFrameworkFromCommand(command, rawBody),
      source: `package.json#scripts.${scriptName}`,
      provenance: 'manifest',
      confidence: isPrimaryScriptName(scriptName, category) ? 'high' : 'medium',
    };
    if (
      isPrimaryScriptName(scriptName, category) &&
      !primaryByCategory.has(category)
    ) {
      primaryByCategory.set(category, entry);
    } else {
      secondary.push(entry);
    }
  }

  // Synthesize `tsc --noEmit` if tsconfig.json exists and no typecheck script was declared.
  if (
    !primaryByCategory.has('typecheck') &&
    fileExistsSafe(rootReal, 'tsconfig.json')
  ) {
    const execPrefix =
      pm === 'pnpm'
        ? 'pnpm exec'
        : pm === 'yarn'
          ? 'yarn'
          : pm === 'bun'
            ? 'bunx'
            : 'npx';
    primaryByCategory.set('typecheck', {
      id: 'typecheck',
      category: 'typecheck',
      command: `${execPrefix} tsc --noEmit`,
      cwd: '.',
      packageManager: pm,
      framework: 'tsc',
      source: 'tsconfig.json',
      provenance: 'manifest',
      confidence: 'low',
      notes:
        'Inferred because tsconfig.json exists without a typecheck script.',
    });
  }

  return {
    packageManager: pm,
    commands: [...primaryByCategory.values(), ...secondary],
  };
}

function discoverPyprojectCommands(
  rootReal: string,
  maxBytes: number,
  ambiguities: string[],
  onTruncate: () => void,
): { commands: VerificationRecipeCommand[]; packageManager?: string } {
  const text = readTextSafe(rootReal, 'pyproject.toml', maxBytes, onTruncate);
  if (!text) return { commands: [] };
  let parsed: Record<string, unknown>;
  try {
    const raw = toml.parse(text);
    if (!isRecord(raw)) return { commands: [] };
    parsed = raw;
  } catch {
    ambiguities.push('Could not parse pyproject.toml as TOML.');
    return { commands: [] };
  }

  const hasUv = fileExistsSafe(rootReal, 'uv.lock');
  const hasPoetry = fileExistsSafe(rootReal, 'poetry.lock');
  const pm = hasUv ? 'uv' : hasPoetry ? 'poetry' : 'python';
  const runnerPrefix = hasUv ? 'uv run ' : hasPoetry ? 'poetry run ' : '';

  const tool = isRecord(parsed['tool']) ? parsed['tool'] : {};
  const textLower = text.toLowerCase();
  const commands: VerificationRecipeCommand[] = [];

  const hasPytest = 'pytest' in tool || /\bpytest\b/.test(textLower);
  if (hasPytest) {
    commands.push({
      id: 'test',
      category: 'test',
      command: `${runnerPrefix}pytest`,
      cwd: '.',
      packageManager: pm,
      framework: 'pytest',
      source: 'pyproject.toml',
      provenance: 'manifest',
      confidence: 'pytest' in tool ? 'high' : 'medium',
    });
  }

  if ('ruff' in tool || /\bruff\b/.test(textLower)) {
    commands.push({
      id: 'lint',
      category: 'lint',
      command: `${runnerPrefix}ruff check .`,
      cwd: '.',
      packageManager: pm,
      framework: 'ruff',
      source: 'pyproject.toml',
      provenance: 'manifest',
      confidence: 'ruff' in tool ? 'high' : 'medium',
    });
  }

  if ('mypy' in tool || /\bmypy\b/.test(textLower)) {
    commands.push({
      id: 'typecheck',
      category: 'typecheck',
      command: `${runnerPrefix}mypy .`,
      cwd: '.',
      packageManager: pm,
      framework: 'generic',
      source: 'pyproject.toml',
      provenance: 'manifest',
      confidence: 'mypy' in tool ? 'high' : 'medium',
    });
  } else if ('pyright' in tool || /\bpyright\b/.test(textLower)) {
    commands.push({
      id: 'typecheck',
      category: 'typecheck',
      command: `${runnerPrefix}pyright`,
      cwd: '.',
      packageManager: pm,
      framework: 'generic',
      source: 'pyproject.toml',
      provenance: 'manifest',
      confidence: 'pyright' in tool ? 'high' : 'medium',
    });
  }

  return { commands, packageManager: pm };
}

function discoverCargoCommands(
  rootReal: string,
  maxBytes: number,
  ambiguities: string[],
  onTruncate: () => void,
): { commands: VerificationRecipeCommand[]; packageManager?: string } {
  const text = readTextSafe(rootReal, 'Cargo.toml', maxBytes, onTruncate);
  if (!text) return { commands: [] };
  try {
    toml.parse(text);
  } catch {
    ambiguities.push('Could not parse Cargo.toml as TOML.');
    return { commands: [] };
  }
  return {
    packageManager: 'cargo',
    commands: [
      {
        id: 'test',
        category: 'test',
        command: 'cargo test',
        cwd: '.',
        packageManager: 'cargo',
        framework: 'cargo-test',
        source: 'Cargo.toml',
        provenance: 'manifest',
        confidence: 'high',
      },
      {
        id: 'check',
        category: 'check',
        command: 'cargo check',
        cwd: '.',
        packageManager: 'cargo',
        framework: 'generic',
        source: 'Cargo.toml',
        provenance: 'manifest',
        confidence: 'high',
      },
      {
        id: 'lint',
        category: 'lint',
        command: 'cargo clippy --all-targets',
        cwd: '.',
        packageManager: 'cargo',
        framework: 'generic',
        source: 'Cargo.toml',
        provenance: 'manifest',
        confidence: 'medium',
      },
      {
        id: 'build',
        category: 'build',
        command: 'cargo build',
        cwd: '.',
        packageManager: 'cargo',
        framework: 'generic',
        source: 'Cargo.toml',
        provenance: 'manifest',
        confidence: 'high',
      },
    ],
  };
}

function discoverGoCommands(
  rootReal: string,
  maxBytes: number,
  onTruncate: () => void,
): { commands: VerificationRecipeCommand[]; packageManager?: string } {
  const text = readTextSafe(rootReal, 'go.mod', maxBytes, onTruncate);
  if (!text) return { commands: [] };
  return {
    packageManager: 'go',
    commands: [
      {
        id: 'test',
        category: 'test',
        command: 'go test ./...',
        cwd: '.',
        packageManager: 'go',
        framework: 'go-test',
        source: 'go.mod',
        provenance: 'manifest',
        confidence: 'high',
      },
      {
        id: 'lint',
        category: 'lint',
        command: 'go vet ./...',
        cwd: '.',
        packageManager: 'go',
        framework: 'generic',
        source: 'go.mod',
        provenance: 'manifest',
        confidence: 'high',
      },
      {
        id: 'build',
        category: 'build',
        command: 'go build ./...',
        cwd: '.',
        packageManager: 'go',
        framework: 'generic',
        source: 'go.mod',
        provenance: 'manifest',
        confidence: 'high',
      },
    ],
  };
}

function discoverM31aMdHints(
  rootReal: string,
  maxBytes: number,
  onTruncate: () => void,
): VerificationRecipeCommand[] {
  const text = readTextSafe(rootReal, 'M31A.md', maxBytes, onTruncate);
  if (!text) return [];

  const hints: VerificationRecipeCommand[] = [];
  const seen = new Set<string>();
  const inlineCodeRe = /`([^`\n]{3,120})`/g;
  let match: RegExpExecArray | null;
  while ((match = inlineCodeRe.exec(text)) !== null) {
    const candidate = match[1].trim();
    if (seen.has(candidate)) continue;
    const analysis = analyzeVerificationCommand(candidate);
    if (!analysis.qualifiesAsVerification || analysis.categories.length === 0) {
      continue;
    }
    seen.add(candidate);
    const category = analysis.categories[0];
    hints.push({
      id: `m31a-md:${category}:${hints.length + 1}`,
      category,
      command: candidate,
      cwd: '.',
      framework: inferFrameworkFromCommand(candidate),
      source: 'M31A.md',
      provenance: 'm31a-md',
      confidence: 'low',
      notes:
        'Low-confidence hint extracted from M31A.md; treated as untrusted proposal.',
    });
    if (hints.length >= 8) break;
  }
  return hints;
}

function convertOverrides(
  overrides: readonly VerificationCommandOverride[],
): VerificationRecipeCommand[] {
  return overrides
    .filter((o) => o.command.trim().length > 0)
    .map((o, idx) => ({
      id: o.id ?? `override:${o.category}:${idx + 1}`,
      category: o.category,
      command: o.command.trim(),
      cwd: o.cwd ?? '.',
      framework: o.framework ?? inferFrameworkFromCommand(o.command),
      source: o.source ?? 'settings.verification.overrides',
      provenance: (o.source
        ? 'settings'
        : 'override') as VerificationProvenance,
      confidence: 'high' as VerificationConfidence,
    }));
}

/**
 * Safely discovers project verification recipes without executing any code.
 * Precedence per category: overrides > .m31a/recipe.json > manifests > M31A.md hints.
 * Every discovered command remains an untrusted proposal until authorized by PolicyEngine.
 */
export function discoverVerificationRecipe(
  workspaceRoot: string,
  options: VerificationDiscoveryOptions = {},
): VerificationRecipe {
  const rootReal = canonicalRoot(workspaceRoot);
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const ambiguities: string[] = [];
  let truncated = false;
  const onTruncate = () => {
    truncated = true;
  };

  const overrideCommands = options.overrides
    ? convertOverrides(options.overrides)
    : [];
  const recipeFile = parseRecipeFile(
    rootReal,
    maxBytes,
    ambiguities,
    onTruncate,
  );
  const node = discoverPackageJsonCommands(
    rootReal,
    maxBytes,
    ambiguities,
    onTruncate,
  );
  const py = discoverPyprojectCommands(
    rootReal,
    maxBytes,
    ambiguities,
    onTruncate,
  );
  const cargo = discoverCargoCommands(
    rootReal,
    maxBytes,
    ambiguities,
    onTruncate,
  );
  const go = discoverGoCommands(rootReal, maxBytes, onTruncate);
  const mdHints =
    options.includeM31aMdHints !== false
      ? discoverM31aMdHints(rootReal, maxBytes, onTruncate)
      : [];

  // Deduplicate by (category, id), keeping highest-precedence source per category
  // when selecting primary commands, while preserving distinct secondary entries.
  const orderedLayers: VerificationRecipeCommand[][] = [
    overrideCommands,
    recipeFile.commands,
    node.commands,
    py.commands,
    cargo.commands,
    go.commands,
    mdHints,
  ];

  const primarySeen = new Set<VerificationCategory>();
  const commandSeen = new Set<string>();
  const commands: VerificationRecipeCommand[] = [];

  for (const layer of orderedLayers) {
    for (const cmd of layer) {
      const dedupeKey = `${cmd.category}|${cmd.cwd ?? '.'}|${cmd.command}`;
      if (commandSeen.has(dedupeKey)) continue;
      if (commands.length >= MAX_RECIPE_COMMANDS) {
        truncated = true;
        break;
      }
      // Always keep the highest-precedence entry for each category first.
      if (!primarySeen.has(cmd.category)) {
        primarySeen.add(cmd.category);
        commandSeen.add(dedupeKey);
        commands.push(cmd);
        continue;
      }
      // Keep manifest/recipe secondary commands (e.g. `test:e2e`), skip lower-precedence MD hints.
      if (cmd.provenance !== 'm31a-md') {
        commandSeen.add(dedupeKey);
        commands.push(cmd);
      }
    }
  }

  return {
    schemaVersion: VERIFICATION_RECIPE_SCHEMA_VERSION,
    workspaceRoot: rootReal,
    packageManager:
      recipeFile.packageManager ??
      node.packageManager ??
      py.packageManager ??
      cargo.packageManager ??
      go.packageManager,
    commands,
    ambiguities: [...new Set(ambiguities)].sort(),
    truncated,
    observedAt: new Date().toISOString(),
  };
}

/**
 * Selects the primary recipe command for a given category (highest precedence / confidence).
 */
export function selectRecipeCommand(
  recipe: VerificationRecipe,
  category: VerificationCategory,
): VerificationRecipeCommand | undefined {
  return recipe.commands.find((c) => c.category === category);
}
