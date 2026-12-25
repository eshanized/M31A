/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: Apache-2.0
 *
 * Deterministic task-aware skill matching (issue #192, stage 3 logic).
 *
 * Inputs: detected project technologies + the current task text + skill
 * metadata (`applicability` frontmatter, when present). Pure function: no
 * I/O, no model calls, no mutation of the SkillManager. Skills are only
 * *ranked for advertisement*; activation still goes through `activate_skill`
 * and all trust/policy checks remain upstream.
 */

import type { SkillDefinition } from '../skills/skillLoader.js';
import type { ProjectPackageProfile, ProjectProfile } from './types.js';
import { profileTechnologyIds } from './projectProfileService.js';

/** Tags that denote a concrete framework ecosystem. */
export const FRAMEWORK_TAGS = new Set([
  'next',
  'react',
  'vue',
  'nuxt',
  'svelte',
  'sveltekit',
  'angular',
  'astro',
  'remix',
  'react-router',
  'express',
  'fastify',
  'nestjs',
  'hono',
  'django',
  'fastapi',
  'flask',
  'react-native',
  'expo',
  'flutter',
  'capacitor',
  'electron',
  'tauri',
]);

const TASK_TAG_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'documentation',
    /\b(docs?|documentation|readme|changelog|write up|technical writing)\b/i,
  ],
  [
    'accessibility',
    /\b(accessib\w*|a11y|wcag|screen reader|keyboard|aria|focus)\b/i,
  ],
  [
    'performance',
    /\b(performance|slow|speed|loading|core web vitals|bundle|caching|optimi[sz]\w*|lazy)\b/i,
  ],
  ['testing', /\b(test\w*|e2e|playwright|cypress|vitest|jest)\b/i],
  [
    'api',
    /\b(api|endpoint|backend|server|route handler|rest|graphql|webhook)\b/i,
  ],
  [
    'database',
    /\b(database|sql|migration|schema|query|postgres|mysql|mongo|redis|sqlite)\b/i,
  ],
  ['devops', /\b(deploy\w*|docker|ci\/cd|pipeline|kubernetes|infra\w*)\b/i],
  ['mobile', /\b(mobile|responsive|navigation|viewport|touch|phone)\b/i],
  [
    'design',
    /\b(landing page|design|layout|typography|visual|ui|ux|frontend|front-end|navigation|page|component|style|styling|css|theme)\b/i,
  ],
  ['debugging', /\b(debug\w*|fix|error|broken|crash|failing)\b/i],
];

/** Web-ish tags that a documentation-only task should not drag in. */
const WEB_TAGS = new Set([
  'frontend',
  'design',
  'accessibility',
  'performance',
  'styling',
  'tailwindcss',
  'css-modules',
  'sass',
  ...FRAMEWORK_TAGS,
]);

/**
 * Explicit framework mention patterns. Deliberately punctuation-aware:
 * bare `next` and `nest` are ordinary English words and must not count as
 * Next.js/NestJS references ("What should I do next?"). Tags missing here
 * fall back to a word-boundary match on the tag itself.
 */
const FRAMEWORK_MENTION_PATTERNS: Record<string, RegExp[]> = {
  next: [/\bnext\.js\b/i, /\bnextjs\b/i],
  react: [/\breact\.js\b/i, /\breactjs\b/i, /\breact(?!\s+to\b)/i],
  vue: [/\bvue\b/i],
  nuxt: [/\bnuxt\b/i],
  svelte: [/\bsvelte\b/i],
  sveltekit: [/\bsveltekit\b/i, /\bsvelte\s+kit\b/i],
  angular: [/\bangular\b/i],
  astro: [/\bastro\b/i],
  remix: [/\bremix\b/i],
  express: [/\bexpress\b/i],
  fastify: [/\bfastify\b/i],
  nestjs: [/\bnestjs\b/i, /\bnest\.js\b/i],
  hono: [/\bhono\b/i],
  django: [/\bdjango\b/i],
  fastapi: [/\bfastapi\b/i],
  flask: [/\bflask\b/i],
  'react-native': [/\breact[-\s]native\b/i],
  expo: [/\bexpo\b/i],
  flutter: [/\bflutter\b/i],
  capacitor: [/\bcapacitor\b/i],
  electron: [/\belectron\b/i],
  tauri: [/\btauri\b/i],
};

export interface SkillMatch {
  name: string;
  score: number;
  reasons: string[];
}

export interface MatchSkillsOptions {
  /** Maximum number of matches returned. Default 8. */
  limit?: number;
}

function taskTagsFor(task: string): Set<string> {
  const tags = new Set<string>();
  for (const [tag, pattern] of TASK_TAG_PATTERNS) {
    if (pattern.test(task)) tags.add(tag);
  }
  return tags;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function explicitlyMentions(task: string, tag: string): boolean {
  const patterns = FRAMEWORK_MENTION_PATTERNS[tag] ?? [
    new RegExp(`\\b${escapeRegExp(tag)}\\b`, 'i'),
  ];
  return patterns.some((pattern) => pattern.test(task));
}

/** Framework tags explicitly mentioned in the task text. */
export function mentionedFrameworkTags(task: string): string[] {
  return [...FRAMEWORK_TAGS].filter((tag) => explicitlyMentions(task, tag));
}

function taskWords(task: string): Set<string> {
  return new Set(
    task
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4),
  );
}

/**
 * Which package (if any) a task targets in a multi-package profile.
 * `ambiguous` preserves uncertainty instead of silently picking one:
 * framework-specific matching then requires evidence shared by every
 * candidate (see scope computation in the matcher).
 */
export type PackageResolution =
  | { kind: 'package'; pkg: ProjectPackageProfile }
  | { kind: 'ambiguous'; candidates: ProjectPackageProfile[] }
  | { kind: 'none' };

function packageTechIds(
  profile: ProjectProfile,
  pkg: ProjectPackageProfile,
): Set<string> {
  const ids = new Set<string>();
  for (const tech of pkg.technologies) ids.add(tech.id);
  for (const lang of pkg.languages) ids.add(lang.toLowerCase());
  for (const pm of pkg.packageManagers) ids.add(pm);
  // Single-package profiles whose package entry carries no technologies
  // (partial fixtures) fall back to the profile-level aggregate, which is
  // the only evidence available for that sole package.
  if (ids.size === 0 && profile.packages.length === 1) {
    return profileTechnologyIds(profile);
  }
  return ids;
}

/** Precondition: candidates is non-empty (callers guard on length). */
function resolutionFromCandidates(
  candidates: ProjectPackageProfile[],
): PackageResolution {
  return candidates.length === 1
    ? { kind: 'package', pkg: candidates[0] }
    : { kind: 'ambiguous', candidates };
}

/**
 * Resolve the package a task targets, deterministically, from (in order):
 * an explicit package path, workspace-relative paths mentioned in the task,
 * package names mentioned in the task, then unambiguous framework mentions.
 * Never selects by scan/alphabetical order. Single-package profiles always
 * resolve to that package; multi-package profiles with no usable evidence
 * stay ambiguous over all packages.
 */
export function resolveTargetPackage(
  profile: ProjectProfile,
  task: string,
  explicitPackagePath?: string,
): PackageResolution {
  const packages = profile.packages;
  if (packages.length === 0) return { kind: 'none' };
  if (packages.length === 1) return { kind: 'package', pkg: packages[0] };

  let normalizedExplicit = explicitPackagePath
    ?.replace(/\\/g, '/')
    .replace(/^\.\//, '');
  while (normalizedExplicit?.endsWith('/')) {
    normalizedExplicit = normalizedExplicit.slice(0, -1);
  }
  if (normalizedExplicit) {
    const byPath = packages.find((p) => p.relativePath === normalizedExplicit);
    if (byPath) return { kind: 'package', pkg: byPath };
  }

  // Workspace-relative paths mentioned in the task, e.g. `apps/frontend`.
  // Tokenize manually (no regex split): separators are whitespace and
  // `" ' ` , ; ( ) [ ]`. Leading `./` and trailing `.,;:` are stripped.
  const rawTokens: string[] = [];
  let currentToken = '';
  for (const ch of task) {
    if (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '"' ||
      ch === "'" ||
      ch === '`' ||
      ch === ',' ||
      ch === ';' ||
      ch === '(' ||
      ch === ')' ||
      ch === '[' ||
      ch === ']'
    ) {
      if (currentToken) {
        rawTokens.push(currentToken);
        currentToken = '';
      }
    } else {
      currentToken += ch;
    }
  }
  if (currentToken) rawTokens.push(currentToken);
  const tokens = rawTokens
    .map((token) => {
      let t = token;
      while (t.startsWith('.') || t.startsWith('/')) t = t.slice(1);
      while (t.endsWith('.') || t.endsWith(':')) {
        t = t.slice(0, -1);
      }
      return t;
    })
    .filter((t) => t.includes('/'));
  const pathCandidates = packages.filter(
    (p) =>
      p.relativePath !== '.' &&
      tokens.some(
        (t) => t === p.relativePath || t.startsWith(`${p.relativePath}/`),
      ),
  );
  if (pathCandidates.length > 0)
    return resolutionFromCandidates(pathCandidates);

  // Package names mentioned as whole tokens.
  const taskLower = task.toLowerCase();
  const nameCandidates = packages.filter((p) => {
    if (!p.name) return false;
    const namePattern = new RegExp(
      `(?<![\\w@/.-])${escapeRegExp(p.name.toLowerCase())}(?![\\w@/.-])`,
    );
    return namePattern.test(taskLower);
  });
  if (nameCandidates.length > 0)
    return resolutionFromCandidates(nameCandidates);

  // Framework mentions: packages carrying a mentioned framework.
  const mentioned = mentionedFrameworkTags(task);
  if (mentioned.length > 0) {
    const frameworkCandidates = packages.filter((p) =>
      mentioned.some((tag) => p.technologies.some((t) => t.id === tag)),
    );
    if (frameworkCandidates.length > 0) {
      return resolutionFromCandidates(frameworkCandidates);
    }
  }

  return { kind: 'ambiguous', candidates: packages };
}

interface MatchScope {
  resolution: PackageResolution;
  /** Ids a framework-specific skill must intersect to pass the gate. */
  gateIds: Set<string>;
  /** Ids used for technology-overlap scoring. */
  scoreIds: Set<string>;
  /** True when a concrete package scope (resolved or ambiguous) applies. */
  scoped: boolean;
}

function computeScope(
  profile: ProjectProfile | undefined,
  task: string,
  explicitPackagePath?: string,
): MatchScope {
  if (!profile) {
    return {
      resolution: { kind: 'none' },
      gateIds: new Set(),
      scoreIds: new Set(),
      scoped: false,
    };
  }
  const resolution = resolveTargetPackage(profile, task, explicitPackagePath);
  const globalIds = profileTechnologyIds(profile);
  if (resolution.kind === 'package') {
    const ids = packageTechIds(profile, resolution.pkg);
    return { resolution, gateIds: ids, scoreIds: ids, scoped: true };
  }
  if (resolution.kind === 'ambiguous') {
    const perPackage = resolution.candidates.map((p) =>
      packageTechIds(profile, p),
    );
    const gateIds = new Set(
      [...perPackage[0]].filter((id) => perPackage.every((s) => s.has(id))),
    );
    const scoreIds = new Set(perPackage.flatMap((s) => [...s]));
    return { resolution, gateIds, scoreIds, scoped: true };
  }
  return { resolution, gateIds: globalIds, scoreIds: globalIds, scoped: false };
}

export interface MatchSkillsContext {
  profile?: ProjectProfile;
  task: string;
  /** Optional explicit workspace-relative package path from caller context. */
  packagePath?: string;
}

export function matchSkills(
  skills: readonly SkillDefinition[],
  context: MatchSkillsContext,
  options: MatchSkillsOptions = {},
): SkillMatch[] {
  const limit = options.limit ?? 8;
  const task = context.task ?? '';
  const taskTags = taskTagsFor(task);
  const words = taskWords(task);
  const scope = computeScope(context.profile, task, context.packagePath);
  const isDocumentationTask = taskTags.has('documentation');

  const matches: SkillMatch[] = [];
  for (const skill of skills) {
    if (skill.disabled) continue;
    const tags = skill.applicability ?? [];
    const tagSet = new Set(tags);
    const reasons: string[] = [];
    let score = 0;

    const frameworkTags = tags.filter((t) => FRAMEWORK_TAGS.has(t));
    const mentioned = frameworkTags.filter((t) => explicitlyMentions(task, t));

    // Framework exclusivity, package-scoped: a React/Next skill must not be
    // offered for a task targeting a Vue package (or another monorepo
    // package) unless the user named the framework. In ambiguous scope the
    // gate is the technology intersection shared by every candidate.
    if (
      frameworkTags.length > 0 &&
      (scope.scoped || scope.gateIds.size > 0) &&
      !frameworkTags.some((t) => scope.gateIds.has(t)) &&
      mentioned.length === 0
    ) {
      continue;
    }

    // Documentation-only tasks do not activate the web pack.
    if (
      isDocumentationTask &&
      tags.length > 0 &&
      !tagSet.has('documentation') &&
      tags.some((t) => WEB_TAGS.has(t)) &&
      mentioned.length === 0
    ) {
      continue;
    }

    const techOverlap = tags.filter((t) => scope.scoreIds.has(t));
    const taskOverlap = tags.filter((t) => taskTags.has(t));
    const countedTags = new Set<string>();
    const addTagScore = (tagList: string[], reasonLabel: string) => {
      const uniqueNewTags = [
        ...new Set(tagList.filter((t) => !countedTags.has(t))),
      ];
      for (const tag of uniqueNewTags) countedTags.add(tag);
      if (uniqueNewTags.length > 0) {
        score += uniqueNewTags.length * 3;
        reasons.push(`${reasonLabel}: ${uniqueNewTags.join(', ')}`);
      }
    };
    addTagScore(techOverlap, 'project technology');
    addTagScore(taskOverlap, 'task intent');
    addTagScore(mentioned, 'explicitly mentioned');

    // Keyword fallback for legacy skills without applicability metadata:
    // name tokens weigh more than description tokens.
    const nameTokens = skill.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const nameHits = [...new Set(nameTokens.filter((t) => words.has(t)))];
    if (nameHits.length > 0) {
      score += nameHits.length * 2;
      reasons.push(`name match: ${nameHits.join(', ')}`);
    }
    const descHits = new Set(
      skill.description
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && words.has(w)),
    );
    if (descHits.size > 0) {
      score += Math.min(descHits.size, 3);
      reasons.push(`description match: ${[...descHits].join(', ')}`);
    }

    if (score > 0) matches.push({ name: skill.name, score, reasons });
  }

  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return matches.slice(0, Math.max(0, limit));
}

/**
 * Decide which skills to *advertise* in a prompt (name + description).
 * This filters advertisement only — activation via `activate_skill` still
 * resolves any enabled skill by name, and trust/policy checks are unchanged.
 *
 * Rules:
 * - Untagged (legacy) skills are always advertised (backwards compatible).
 * - With a task: tagged skills are advertised only when `matchSkills`
 *   selects them (package-scoped); if nothing matches, fall back to the
 *   profile rule below.
 * - Profile-only rule (no usable task match): a tagged skill needs
 *   technology evidence in scope — framework tags must intersect the gate
 *   ids (the resolved package, or the intersection across ambiguous
 *   candidates), other tags must intersect the score ids. Project
 *   relevance alone therefore never advertises an unrelated domain's
 *   skills (e.g. detecting Next.js does not surface database, mobile, or
 *   DevOps skills); those appear when the task actually asks for them.
 */
export function selectAdvertisedSkills(
  skills: readonly SkillDefinition[],
  profile?: ProjectProfile,
  task?: string,
  options?: { packagePath?: string },
): SkillDefinition[] {
  let matchedNames: Set<string> | null = null;
  if (task) {
    const matches = matchSkills(
      skills,
      { profile, task, packagePath: options?.packagePath },
      { limit: 50 },
    );
    if (matches.length > 0) {
      matchedNames = new Set(matches.map((m) => m.name));
    }
  }
  const scope = computeScope(profile, task ?? '', options?.packagePath);

  return skills.filter((skill) => {
    if (skill.disabled) return false;
    const tags = skill.applicability ?? [];
    if (tags.length === 0) return true;
    if (matchedNames) return matchedNames.has(skill.name);
    if (!profile) return false;
    // Framework-specific skills must pass the framework gate even when
    // they also carry generic tags (e.g. `typescript` must not smuggle an
    // Angular skill into every TypeScript project).
    const frameworkTags = tags.filter((t) => FRAMEWORK_TAGS.has(t));
    if (frameworkTags.length > 0) {
      return frameworkTags.some((t) => scope.gateIds.has(t));
    }
    return tags.some((t) => scope.scoreIds.has(t));
  });
}
