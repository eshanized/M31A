import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const BUILTIN_DIR = join(
  REPO_ROOT,
  'packages',
  'core',
  'src',
  'skills',
  'builtin',
);

/**
 * First-party skill catalogue shipped with every installation (issue #192).
 * Keep in sync with packages/core/src/skills/builtin/ when adding skills.
 */
const EXPECTED_WEB_PACK_SKILLS = [
  'frontend-design',
  'frontend-foundations',
  'react-patterns',
  'nextjs',
  'vue-nuxt',
  'svelte-sveltekit',
  'angular',
  'astro-vite',
  'styling-systems',
  'web-accessibility',
  'web-performance',
  'browser-testing',
];

/** Stage-5 packs (#192): backend, Python, database, DevOps, mobile, docs, testing. */
const EXPECTED_BROADER_PACK_SKILLS = [
  'backend-api',
  'python-development',
  'database-design',
  'devops-delivery',
  'mobile-development',
  'documentation-writing',
  'testing-quality',
];

const EXPECTED_PACK_SKILLS = [
  ...EXPECTED_WEB_PACK_SKILLS,
  ...EXPECTED_BROADER_PACK_SKILLS,
];

function readFrontmatter(skillDir: string): Record<string, string> {
  const raw = readFileSync(join(BUILTIN_DIR, skillDir, 'SKILL.md'), 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  expect(
    match,
    `${skillDir}/SKILL.md must start with YAML frontmatter`,
  ).toBeTruthy();
  const fields: Record<string, string> = {};
  for (const line of match![1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return fields;
}

describe('builtin skill catalogue', () => {
  it('ships the curated web skill pack in the source tree', () => {
    for (const skill of EXPECTED_PACK_SKILLS) {
      const skillMd = join(BUILTIN_DIR, skill, 'SKILL.md');
      expect(existsSync(skillMd), `${skill}/SKILL.md`).toBe(true);
    }
    // skill-creator predates the pack and must keep shipping.
    expect(existsSync(join(BUILTIN_DIR, 'skill-creator', 'SKILL.md'))).toBe(
      true,
    );
  });

  it('gives every pack skill a name, description, and applicability tags', () => {
    for (const skill of EXPECTED_PACK_SKILLS) {
      const fields = readFrontmatter(skill);
      expect(fields['name'], `${skill} name`).toBe(skill);
      expect(
        fields['description']?.length,
        `${skill} description`,
      ).toBeGreaterThan(40);
      expect(fields['applicability'], `${skill} applicability`).toMatch(
        /^\[.*\]$/,
      );
      const tags = fields['applicability']
        .slice(1, -1)
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      expect(tags.length, `${skill} tag count`).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(tag, `${skill} tag ${tag}`).toMatch(/^[a-z][a-z0-9-]*$/);
      }
    }
  });

  it('discovers no undocumented skill directories', () => {
    const dirs = readdirSync(BUILTIN_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect(dirs).toEqual([...EXPECTED_PACK_SKILLS, 'skill-creator'].sort());
  });

  it('fails the bundle build closed when builtin skills are missing', () => {
    const copyAssets = readFileSync(
      join(REPO_ROOT, 'scripts', 'copy_bundle_assets.js'),
      'utf8',
    );
    expect(copyAssets).toContain('built-in skills not found at');
    // The guard must exit non-zero, not silently skip (pre-#192 behavior).
    const guardIndex = copyAssets.indexOf('built-in skills not found at');
    expect(copyAssets.slice(guardIndex, guardIndex + 400)).toContain(
      'process.exit(1)',
    );
  });

  it('embeds the catalogue in SEA binaries and ships it in the npm package', () => {
    const buildBinary = readFileSync(
      join(REPO_ROOT, 'scripts', 'build_binary.js'),
      'utf8',
    );
    expect(buildBinary).toContain(
      "addBundleSubdirAssets('builtin', 'builtin')",
    );

    const rootPkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { files?: string[] };
    expect(rootPkg.files).toContain('bundle/');

    // Supporting resources (skill-creator scripts) exist in the source
    // tree and are copied recursively by the bundle step.
    for (const script of [
      'init_skill.cjs',
      'package_skill.cjs',
      'validate_skill.cjs',
    ]) {
      expect(
        existsSync(join(BUILTIN_DIR, 'skill-creator', 'scripts', script)),
        script,
      ).toBe(true);
    }
  });

  it('copies skills recursively so references and scripts ship too', () => {
    const copyAssets = readFileSync(
      join(REPO_ROOT, 'scripts', 'copy_bundle_assets.js'),
      'utf8',
    );
    expect(copyAssets).toContain(
      "join(root, 'packages/core/src/skills/builtin')",
    );
    expect(copyAssets).toContain("join(bundleDir, 'builtin')");
    expect(copyAssets).toContain('recursive: true');
  });
});
