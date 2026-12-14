import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const docsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contentRoot = path.join(docsRoot, 'content');
const allLocales = ['en', 'bn', 'hi'];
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
  if (cleaned === 'index') return `/${locale}`;
  if (cleaned.endsWith('/index')) {
    return `/${locale}/${cleaned.slice(0, -'/index'.length)}`;
  }
  return `/${locale}/${cleaned}`;
}

function getFrontMatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return undefined;
  return match[1];
}

async function validatePage(filePath, content, validRoutes) {
  const issues = [];
  const relativePath = path.relative(docsRoot, filePath);
  const frontMatter = getFrontMatter(content);
  if (!frontMatter) {
    issues.push(`${relativePath} is missing YAML front matter`);
  } else {
    for (const field of ['title', 'description']) {
      const match = frontMatter.match(new RegExp(`^\\s*${field}:\\s*(.+)$`, 'm'));
      if (!match || !match[1].trim() || /^(['"]?)\1$/.test(match[1].trim())) {
        issues.push(`${relativePath} has no non-empty front matter ${field}`);
      }
    }
  }

  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
  if (!body) issues.push(`${relativePath} has no page content`);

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
      if (target.startsWith('/')) {
        if (!validRoutes.has(target)) {
          issues.push(`${relativePath}:${i + 1} unknown Docus route "${target}"`);
        }
        continue;
      }

      if (target.startsWith('./') || target.startsWith('../') || target.endsWith('.md')) {
        const resolved = path.resolve(path.dirname(filePath), target);
        const candidates = [
          resolved,
          `${resolved}.md`,
          path.join(resolved, 'index.md'),
        ];
        let exists = false;
        for (const candidate of candidates) {
          try {
            await fs.access(candidate);
            exists = true;
            break;
          } catch {
            // Try the next supported Markdown target form.
          }
        }
        if (!exists) {
          issues.push(`${relativePath}:${i + 1} missing relative link target "${target}"`);
        }
      }
    }
  }
  if (inFence) issues.push(`${relativePath} has an unclosed code fence`);
  return issues;
}

async function main() {
  const localeRelativeFiles = new Map();
  const validRoutes = new Set(['/']);

  for (const locale of allLocales) {
    const localeDir = path.join(contentRoot, locale);
    for (const section of expectedSections) {
      const navPath = path.join(localeDir, section, '.navigation.yml');
      const navText = await fs.readFile(navPath, 'utf8');
      if (!/^title:\s+\S+/m.test(navText) || !/^icon:\s+\S+/m.test(navText)) {
        throw new Error(`Invalid .navigation.yml metadata in ${path.relative(docsRoot, navPath)}`);
      }
    }

    const mdFiles = await collectFiles(localeDir, '.md');
    if (mdFiles.length === 0) {
      throw new Error(`No Markdown pages found for locale "${locale}"`);
    }
    const relSet = new Set(
      mdFiles.map((file) => path.relative(localeDir, file).split(path.sep).join('/')),
    );
    localeRelativeFiles.set(locale, relSet);
    for (const rel of relSet) validRoutes.add(toDocusRoute(locale, rel));
  }

  const englishRel = localeRelativeFiles.get('en');
  for (const locale of otherLocales) {
    const locRel = localeRelativeFiles.get(locale);
    const missing = [...englishRel].filter((rel) => !locRel.has(rel)).sort();
    const extra = [...locRel].filter((rel) => !englishRel.has(rel)).sort();
    if (missing.length || extra.length) {
      console.error(`Locale filename mismatch for "${locale}":`);
      for (const rel of missing) console.error(`  missing: ${rel}`);
      for (const rel of extra) console.error(`  extra:   ${rel}`);
      process.exitCode = 1;
    }
  }
  if (process.exitCode) throw new Error('Localized documentation paths are not in parity.');

  const issues = [];
  const englishBodies = new Map();
  for (const rel of englishRel) {
    const raw = await fs.readFile(path.join(contentRoot, 'en', rel), 'utf8');
    englishBodies.set(rel, raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim());
  }

  for (const locale of allLocales) {
    const localeDir = path.join(contentRoot, locale);
    for (const rel of localeRelativeFiles.get(locale)) {
      const fullPath = path.join(localeDir, rel);
      const raw = await fs.readFile(fullPath, 'utf8');
      issues.push(...(await validatePage(fullPath, raw, validRoutes)));

      if (locale !== 'en') {
        const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
        if (body && body === englishBodies.get(rel)) {
          issues.push(
            `content/${locale}/${rel} is identical to English; review whether the page was translated`,
          );
        }
      }
    }
  }

  if (issues.length) {
    console.error('Documentation validation issues found:');
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exit(1);
  }

  const pageCount = englishRel.size - 1;
  console.log(
    `Docus documentation OK: ${pageCount} pages in English, Bengali, and Hindi; front matter, content, locale parity, navigation, fences, and internal links validated.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
