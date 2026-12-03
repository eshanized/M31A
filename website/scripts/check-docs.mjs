import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const websiteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const englishRoot = path.join(websiteRoot, 'docs');
const locales = ['bn', 'hi'];
const requiredGuides = [
  'guides/index.md',
  'guides/voice-mode.md',
  'guides/browser-agent.md',
  'guides/retry-and-rate-limits.md',
  'guides/devtools.md',
  'guides/agents-and-teams.md',
  'guides/task-tracker.md',
];
const errors = [];

async function markdownFiles(directory, prefix = '') {
  const entries = await readdir(directory, {withFileTypes: true});
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? path.posix.join(prefix, entry.name) : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await markdownFiles(absolute, relative));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relative);
    }
  }
  return files;
}

const englishFiles = await markdownFiles(englishRoot);
for (const locale of locales) {
  const localeRoot = path.join(websiteRoot, locale, 'docs');
  const localizedFiles = await markdownFiles(localeRoot);
  const missing = englishFiles.filter((file) => !localizedFiles.includes(file));
  const extra = localizedFiles.filter((file) => !englishFiles.includes(file));
  if (missing.length) errors.push(locale + ': missing translations: ' + missing.join(', '));
  if (extra.length) errors.push(locale + ': files without English source: ' + extra.join(', '));
  for (const guide of requiredGuides) {
    if (!localizedFiles.includes(guide)) errors.push(locale + ': required guide missing: ' + guide);
  }
}

const config = await readFile(path.join(websiteRoot, '.vitepress', 'config.mjs'), 'utf8');
if (!config.includes("localizeSidebar('/hi', sidebarTranslations.hi)")) {
  errors.push('Hindi sidebar translation map is not connected to the VitePress sidebar.');
}
if (!config.includes("localizeSidebar('/bn', sidebarTranslations.bn)")) {
  errors.push('Bengali sidebar translation map is not connected to the VitePress sidebar.');
}
const labelChecks = {
  bn: ['ব্যবহারকারী গাইড', 'ভয়েস মোড', 'ব্রাউজার এজেন্ট', 'টাস্ক ট্র্যাকার'],
  hi: ['उपयोगकर्ता गाइड', 'वॉइस मोड', 'ब्राउज़र एजेंट', 'टास्क ट्रैकर'],
};
for (const locale of locales) {
  for (const label of labelChecks[locale]) {
    if (!config.includes(label)) errors.push(locale + ': localized sidebar label missing: ' + label);
  }
}

if (errors.length) {
  console.error('Documentation coverage check failed:');
  for (const error of errors) console.error('- ' + error);
  process.exitCode = 1;
} else {
  console.log('Documentation coverage OK: ' + englishFiles.length + ' Markdown pages in English, Bengali, and Hindi.');
}
