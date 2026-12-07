import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const docsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contentRoot = path.join(docsRoot, 'content');
const englishRoot = path.join(contentRoot, 'en');
const otherLocales = ['bn', 'hi'];
const expectedSections = [
  '1.getting-started',
  '2.concepts',
  '3.tutorials',
  '4.guides',
  '5.integrations',
  '6.reference',
  '7.contributing',
];

async function collectFiles(dir, extension) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(fullPath, extension)));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(fullPath);
    }
  }
  return files;
}

function toDocusRoute(locale, relativeMdPath) {
  const normalized = relativeMdPath.split(path.sep).join('/');
  const withoutExt = normalized.replace(/\.md$/, '');
  const cleaned = withoutExt
    .split('/')
    .map((segment) => segment.replace(/^\d+\./, ''))
    .join('/');
  if (cleaned === 'index') {
    return `/${locale}`;
  }
  if (cleaned.endsWith('/index')) {
    return `/${locale}/${cleaned.slice(0, -'/index'.length)}`;
  }
  return `/${locale}/${cleaned}`;
}

function validateMarkdown(filePath, content, validRoutes) {
  const issues = [];
  const lines = content.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^(https?:|mailto:|#)/.test(target)) continue;
      if (target.startsWith('/') && !validRoutes.has(target)) {
        issues.push(`${path.relative(docsRoot, filePath)}:${i + 1} unknown route "${target}"`);
      }
    }
  }
  if (inFence) {
    issues.push(`${path.relative(docsRoot, filePath)} has an unclosed code fence`);
  }
  return issues;
}

async function main() {
  const allLocales = ['en', ...otherLocales];
  const localeRelativeFiles = new Map();
  const validRoutes = new Set(['/']);

  for (const locale of allLocales) {
    const localeDir = path.join(contentRoot, locale);
    for (const section of expectedSections) {
      const navPath = path.join(localeDir, section, '.navigation.yml');
      try {
        const navText = await fs.readFile(navPath, 'utf8');
        if (!/^title:\s+\S+/m.test(navText) || !/^icon:\s+\S+/m.test(navText)) {
          throw new Error(`Invalid .navigation.yml metadata in ${navPath}`);
        }
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw new Error(`Missing .navigation.yml in ${path.join(locale, section)}`);
        }
        throw err;
      }
    }

    const mdFiles = await collectFiles(localeDir, '.md');
    const relSet = new Set(
      mdFiles.map((file) => path.relative(localeDir, file).split(path.sep).join('/')),
    );
    localeRelativeFiles.set(locale, relSet);

    for (const rel of relSet) {
      validRoutes.add(toDocusRoute(locale, rel));
    }
  }

  const englishRel = localeRelativeFiles.get('en');
  for (const locale of otherLocales) {
    const locRel = localeRelativeFiles.get(locale);
    const missing = [...englishRel].filter((rel) => !locRel.has(rel)).sort();
    const extra = [...locRel].filter((rel) => !englishRel.has(rel)).sort();
    if (missing.length || extra.length) {
      console.error(`Locale mismatch for "${locale}":`);
      for (const rel of missing) console.error(`  missing: ${rel}`);
      for (const rel of extra) console.error(`  extra:   ${rel}`);
      process.exit(1);
    }
  }

  const issues = [];
  for (const locale of allLocales) {
    const localeDir = path.join(contentRoot, locale);
    for (const rel of localeRelativeFiles.get(locale)) {
      const fullPath = path.join(localeDir, rel);
      const raw = await fs.readFile(fullPath, 'utf8');
      issues.push(...validateMarkdown(fullPath, raw, validRoutes));
    }
  }

  if (issues.length > 0) {
    console.error('Documentation validation issues found:');
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exit(1);
  }

  const docCount = [...englishRel].filter((rel) => rel !== 'index.md').length;
  console.log(
    `Docus documentation OK: ${docCount} doc pages (+ landing page) in English, Bengali, and Hindi.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
