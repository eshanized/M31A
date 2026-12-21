#!/usr/bin/env tsx

import { execFileSync } from 'node:child_process';
import * as readline from 'node:readline/promises';
import * as process from 'node:process';

const PROTECTED_BRANCHES = new Set(['master', 'main', 'HEAD']);
const BATCH_SIZE = 50;

interface Options {
  remote: string;
  dryRun: boolean;
  yes: boolean;
  localOnly: boolean;
  remoteOnly: boolean;
}

function runCmd(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function tryRunCmd(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    remote: 'origin',
    dryRun: false,
    yes: false,
    localOnly: false,
    remoteOnly: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--remote':
        options.remote = argv[++i] ?? options.remote;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--yes':
      case '-y':
        options.yes = true;
        break;
      case '--local-only':
        options.localOnly = true;
        break;
      case '--remote-only':
        options.remoteOnly = true;
        break;
      case '--help':
      case '-h':
        console.log(`Usage: tsx scripts/purge-branches.ts [options]

Deletes every local and remote-tracking branch except protected ones
(master, main, HEAD and the currently checked-out branch).

Options:
  --remote <name>   Remote to clean (default: origin)
  --dry-run         Show what would be deleted without deleting
  -y, --yes         Skip the confirmation prompt
  --local-only      Only delete local branches
  --remote-only     Only delete branches on the remote
  -h, --help        Show this help`);
        process.exit(0);
        break;
      default:
        console.error(`Unknown argument: ${arg}`);
        process.exit(1);
    }
  }

  if (options.localOnly && options.remoteOnly) {
    console.error('--local-only and --remote-only cannot be used together.');
    process.exit(1);
  }

  return options;
}

function listBranches(refNamespace: string, lstrip: number): string[] {
  const output = runCmd('git', [
    'for-each-ref',
    `--format=%(refname:lstrip=${lstrip})`,
    refNamespace,
  ]);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function isProtected(branch: string, currentBranch: string): boolean {
  return PROTECTED_BRANCHES.has(branch) || branch === currentBranch;
}

async function confirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await rl.question(message);
  rl.close();
  return answer.trim().toLowerCase() === 'y';
}

function printBranches(title: string, branches: string[]): void {
  console.log(`\n${title} (${branches.length}):`);
  console.log('-'.repeat(title.length + 8));
  branches.forEach((b) => console.log(` - ${b}`));
}

function deleteLocalBranches(branches: string[]): number {
  let failed = 0;
  for (const branch of branches) {
    if (tryRunCmd('git', ['branch', '-D', branch])) {
      console.log(`  deleted local branch ${branch}`);
    } else {
      console.error(`  failed to delete local branch ${branch}`);
      failed++;
    }
  }
  return failed;
}

function deleteRemoteBranches(remote: string, branches: string[]): number {
  let failed = 0;
  for (let i = 0; i < branches.length; i += BATCH_SIZE) {
    const batch = branches.slice(i, i + BATCH_SIZE);
    console.log(
      `  deleting remote batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} branches)...`,
    );
    if (tryRunCmd('git', ['push', remote, '--delete', ...batch])) {
      continue;
    }
    console.warn('  batch failed, retrying branches individually...');
    for (const branch of batch) {
      if (tryRunCmd('git', ['push', remote, '--delete', branch])) {
        console.log(`  deleted remote branch ${remote}/${branch}`);
      } else {
        console.error(`  failed to delete remote branch ${remote}/${branch}`);
        failed++;
      }
    }
  }
  return failed;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (!tryRunCmd('git', ['--version'])) {
    console.error('Error: "git" is required.');
    process.exit(1);
  }
  if (!tryRunCmd('git', ['rev-parse', '--git-dir'])) {
    console.error('Error: not inside a git repository.');
    process.exit(1);
  }

  const remotes = runCmd('git', ['remote']).split(/\r?\n/).filter(Boolean);
  if (!options.localOnly && !remotes.includes(options.remote)) {
    console.error(
      `Error: remote "${options.remote}" not found. Available remotes: ${remotes.join(', ') || 'none'}`,
    );
    process.exit(1);
  }

  const currentBranch = runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD']);

  console.log(
    `Current branch: ${currentBranch} (protected)\nRemote: ${options.remote}`,
  );

  // Make sure the remote-tracking refs reflect the actual remote state.
  if (!options.localOnly && !options.dryRun) {
    tryRunCmd('git', ['fetch', options.remote, '--prune']);
  }

  const localBranches = options.remoteOnly
    ? []
    : listBranches('refs/heads', 2).filter(
        (b) => !isProtected(b, currentBranch),
      );

  const remoteBranches = options.localOnly
    ? []
    : listBranches(`refs/remotes/${options.remote}`, 3).filter(
        (b) => !isProtected(b, currentBranch),
      );

  if (localBranches.length === 0 && remoteBranches.length === 0) {
    console.log('\nNothing to delete.');
    return;
  }

  if (localBranches.length > 0) {
    printBranches('Local branches to delete', localBranches);
  }
  if (remoteBranches.length > 0) {
    printBranches(
      `Remote branches to delete on ${options.remote}`,
      remoteBranches,
    );
  }

  if (options.dryRun) {
    console.log('\nDry run: nothing was deleted.');
    return;
  }

  if (
    !options.yes &&
    !(await confirm(
      `\nDelete these ${localBranches.length} local and ${remoteBranches.length} remote branches? (y/N) `,
    ))
  ) {
    console.log('Operation cancelled.');
    return;
  }

  let failed = 0;

  if (localBranches.length > 0) {
    console.log('\nDeleting local branches...');
    failed += deleteLocalBranches(localBranches);
  }

  if (remoteBranches.length > 0) {
    console.log(`\nDeleting branches on ${options.remote}...`);
    failed += deleteRemoteBranches(options.remote, remoteBranches);
    console.log(`\nPruning stale ${options.remote} tracking refs...`);
    tryRunCmd('git', ['remote', 'prune', options.remote]);
  }

  if (failed > 0) {
    console.error(`\nDone with ${failed} failure(s).`);
    process.exit(1);
  }
  console.log('\nCleanup complete.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
