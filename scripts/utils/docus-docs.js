import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * Recursively copies Docus Markdown files while stripping numeric ordering prefixes
 * (e.g. `1.getting-started/3.installation.md` -> `getting-started/installation.md`).
 *
 * @param {string} srcDir
 * @param {string} destDir
 * @param {boolean} isRoot
 */
export function copyDocusMarkdownTree(srcDir, destDir, isRoot = true) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    if (entry.name.startsWith('.')) {
      continue;
    }
    const cleanName = entry.name.replace(/^\d+\./, '');
    const destPath = join(destDir, cleanName);
    if (entry.isDirectory()) {
      copyDocusMarkdownTree(srcPath, destPath, false);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      if (isRoot && entry.name === 'index.md') {
        continue;
      }
      mkdirSync(destDir, { recursive: true });
      cpSync(srcPath, destPath, { dereference: true });
    }
  }
}

/**
 * Copies English documentation Markdown into `docsDest` without copying Nuxt/Docus
 * app tooling (`node_modules`, `.nuxt`, `.output`) into build or bundle outputs.
 *
 * @param {string} repoRoot
 * @param {string} docsDest
 * @returns {'docus' | 'legacy' | null}
 */
export function copyDocsToTarget(repoRoot, docsDest) {
  if (existsSync(docsDest)) {
    rmSync(docsDest, { recursive: true, force: true });
  }

  const docusEnSrc = join(repoRoot, 'docs', 'content', 'en');
  if (existsSync(docusEnSrc)) {
    mkdirSync(docsDest, { recursive: true });
    copyDocusMarkdownTree(docusEnSrc, docsDest, true);
    const sidebarMarker = join(docsDest, 'sidebar.json');
    if (!existsSync(sidebarMarker)) {
      writeFileSync(sidebarMarker, '{}\n', 'utf8');
    }
    return 'docus';
  }

  const legacyDocsSrc = join(repoRoot, 'docs');
  if (
    existsSync(legacyDocsSrc) &&
    !existsSync(join(legacyDocsSrc, 'nuxt.config.ts'))
  ) {
    cpSync(legacyDocsSrc, docsDest, { recursive: true, dereference: true });
    return 'legacy';
  }

  return null;
}
