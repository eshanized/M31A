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
import type { ProjectProfile } from './types.js';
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
    /\b(landing page|design|layout|typography|visual|ui|ux|frontend|front-end|page|component|style|styling|css|theme)\b/i,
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

const FRAMEWORK_MENTIONS: Record<string, string[]> = {
  next: ['next.js', 'nextjs', 'next'],
  react: ['react'],
  vue: ['vue'],
  nuxt: ['nuxt'],
  svelte: ['svelte'],
  sveltekit: ['sveltekit', 'svelte kit'],
  angular: ['angular'],
  astro: ['astro'],
  remix: ['remix'],
  express: ['express'],
  fastify: ['fastify'],
  nestjs: ['nestjs', 'nest.js', 'nest'],
  hono: ['hono'],
  django: ['django'],
  fastapi: ['fastapi'],
  flask: ['flask'],
  'react-native': ['react native', 'react-native'],
  expo: ['expo'],
  flutter: ['flutter'],
  capacitor: ['capacitor'],
  electron: ['electron'],
  tauri: ['tauri'],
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

function explicitlyMentions(taskLower: string, tag: string): boolean {
  const aliases = FRAMEWORK_MENTIONS[tag] ?? [tag];
  return aliases.some(
    (alias) =>
      taskLower === alias ||
      taskLower.includes(` ${alias} `) ||
      taskLower.includes(`${alias} `) ||
      taskLower.startsWith(`${alias} `) ||
      taskLower.includes(` ${alias}`),
  );
}

function taskWords(task: string): Set<string> {
  return new Set(
    task
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4),
  );
}

export function matchSkills(
  skills: readonly SkillDefinition[],
  context: { profile?: ProjectProfile; task: string },
  options: MatchSkillsOptions = {},
): SkillMatch[] {
  const limit = options.limit ?? 8;
  const task = context.task ?? '';
  const taskLower = ` ${task.toLowerCase()} `;
  const taskTags = taskTagsFor(task);
  const words = taskWords(task);
  const techIds = context.profile
    ? profileTechnologyIds(context.profile)
    : new Set<string>();
  const isDocumentationTask = taskTags.has('documentation');

  const matches: SkillMatch[] = [];
  for (const skill of skills) {
    if (skill.disabled) continue;
    const tags = skill.applicability ?? [];
    const tagSet = new Set(tags);
    const reasons: string[] = [];
    let score = 0;

    const frameworkTags = tags.filter((t) => FRAMEWORK_TAGS.has(t));
    const mentioned = frameworkTags.filter((t) =>
      explicitlyMentions(taskLower, t),
    );

    // Framework exclusivity: a React/Next skill must not be offered for a
    // detected Vue/Nuxt project (and vice versa) unless the user named it.
    if (
      frameworkTags.length > 0 &&
      techIds.size > 0 &&
      !frameworkTags.some((t) => techIds.has(t)) &&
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

    const techOverlap = tags.filter((t) => techIds.has(t));
    if (techOverlap.length > 0) {
      score += techOverlap.length * 3;
      reasons.push(`project technology: ${techOverlap.join(', ')}`);
    }

    const taskOverlap = tags.filter((t) => taskTags.has(t));
    if (taskOverlap.length > 0) {
      score += taskOverlap.length * 3;
      reasons.push(`task intent: ${taskOverlap.join(', ')}`);
    }

    if (mentioned.length > 0) {
      score += mentioned.length * 3;
      reasons.push(`explicitly mentioned: ${mentioned.join(', ')}`);
    }

    // Keyword fallback for legacy skills without applicability metadata:
    // name tokens weigh more than description tokens.
    const nameTokens = skill.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const nameHits = nameTokens.filter((t) => words.has(t));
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
 *   selects them; if nothing matches, fall back to the profile rule.
 * - Without a task: tagged skills need profile overlap, except
 *   framework-neutral tagged skills, which are advertised when the profile
 *   evidences any framework/backend technology.
 */
export function selectAdvertisedSkills(
  skills: readonly SkillDefinition[],
  profile?: ProjectProfile,
  task?: string,
): SkillDefinition[] {
  const techIds = profile ? profileTechnologyIds(profile) : new Set<string>();
  const hasFrameworkTech = profile
    ? profile.technologies.some(
        (t) => t.category === 'framework' || t.category === 'backend',
      )
    : false;

  let matchedNames: Set<string> | null = null;
  if (task) {
    const matches = matchSkills(skills, { profile, task }, { limit: 50 });
    if (matches.length > 0) {
      matchedNames = new Set(matches.map((m) => m.name));
    }
  }

  return skills.filter((skill) => {
    if (skill.disabled) return false;
    const tags = skill.applicability ?? [];
    if (tags.length === 0) return true;
    if (matchedNames) return matchedNames.has(skill.name);
    if (tags.some((t) => techIds.has(t))) return true;
    const isFrameworkSpecific = tags.some((t) => FRAMEWORK_TAGS.has(t));
    return !isFrameworkSpecific && hasFrameworkTech;
  });
}
