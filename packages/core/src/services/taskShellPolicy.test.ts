import { describe, expect, it } from 'vitest';
import {
  analyzeReadOnlyShellCommand,
  analyzeVerificationCommand,
  classifyToolCapability,
} from './taskShellPolicy.js';
import { Kind } from '../tools/tools.js';
import {
  APPLY_PATCH_TOOL_NAME,
  EDIT_TOOL_NAME,
  KILL_BACKGROUND_PROCESS_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SHELL_TOOL_NAME,
  TRACKER_CREATE_TASK_TOOL_NAME,
  WRITE_FILE_TOOL_NAME,
} from '../tools/tool-names.js';

describe('taskShellPolicy capability classification', () => {
  it('classifies built-in, tracker, MCP, and shell tools accurately', () => {
    expect(classifyToolCapability(EDIT_TOOL_NAME, Kind.Edit)).toBe(
      'workspace_mutation',
    );
    expect(classifyToolCapability(WRITE_FILE_TOOL_NAME, Kind.Edit)).toBe(
      'workspace_mutation',
    );
    expect(classifyToolCapability(APPLY_PATCH_TOOL_NAME, Kind.Edit)).toBe(
      'workspace_mutation',
    );
    expect(classifyToolCapability(SHELL_TOOL_NAME, Kind.Execute)).toBe(
      'shell_execution',
    );
    expect(
      classifyToolCapability(KILL_BACKGROUND_PROCESS_TOOL_NAME, Kind.Execute),
    ).toBe('external_mutation');
    expect(
      classifyToolCapability(TRACKER_CREATE_TASK_TOOL_NAME, Kind.Edit),
    ).toBe('tracker_state');
    expect(classifyToolCapability(READ_FILE_TOOL_NAME, Kind.Read)).toBe(
      'read_only',
    );
    // Unannotated MCP tool fails closed to external_mutation.
    expect(classifyToolCapability('mcp_github_create_issue', Kind.Other)).toBe(
      'external_mutation',
    );
    expect(
      classifyToolCapability('mcp_docs_search', Kind.Other, {
        readOnlyHint: true,
      }),
    ).toBe('read_only');
    expect(classifyToolCapability('custom_delete', Kind.Delete)).toBe(
      'workspace_mutation',
    );
  });

  it('fails closed for unknown, Kind.Other, and project-discovered tools', () => {
    // Project-discovered subprocess tools are external_mutation by default.
    expect(classifyToolCapability('discovered_tool_deploy', Kind.Other)).toBe(
      'external_mutation',
    );
    expect(
      classifyToolCapability('some_tool', Kind.Other, null, false, {
        isDiscoveredTool: true,
      }),
    ).toBe('external_mutation');
    // Only a trusted explicit declaration may make a discovered tool read-only.
    expect(
      classifyToolCapability(
        'discovered_tool_lookup',
        Kind.Other,
        null,
        false,
        {
          trustedReadOnly: true,
        },
      ),
    ).toBe('read_only');
    expect(
      classifyToolCapability('discovered_tool_lookup', Kind.Other, {
        trustedReadOnly: true,
      }),
    ).toBe('read_only');
    // Unknown Kind.Other / unclassified / unknown Agent tools fail closed.
    expect(classifyToolCapability('custom_other_mutator', Kind.Other)).toBe(
      'external_mutation',
    );
    expect(classifyToolCapability('totally_unknown_tool')).toBe(
      'external_mutation',
    );
    expect(classifyToolCapability('custom_agent', Kind.Agent)).toBe(
      'external_mutation',
    );
    expect(classifyToolCapability('custom_sender', Kind.Communicate)).toBe(
      'external_mutation',
    );
    // Audited built-ins remain read-only / tracker / delegation-control.
    expect(classifyToolCapability('read_file', Kind.Read)).toBe('read_only');
    expect(classifyToolCapability('write_todos', Kind.Other)).toBe(
      'tracker_state',
    );
    expect(classifyToolCapability('invoke_agent', Kind.Agent)).toBe(
      'read_only',
    );
    expect(classifyToolCapability('glob', Kind.Search)).toBe('read_only');
  });
});

describe('analyzeReadOnlyShellCommand (fail-closed)', () => {
  it('allows genuinely safe observational commands', () => {
    expect(analyzeReadOnlyShellCommand('git status').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('git diff').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('git log -n 5').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('cat README.md').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('git status && git diff').allowed).toBe(
      true,
    );
    expect(
      analyzeReadOnlyShellCommand('grep -rn "logo" src | head -n 20').allowed,
    ).toBe(true);
    expect(analyzeReadOnlyShellCommand('git branch').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('git tag -l').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('find src -name "*.ts"').allowed).toBe(
      true,
    );
    expect(analyzeReadOnlyShellCommand('sort -rn file.txt').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('sort -k 2 file.txt').allowed).toBe(
      true,
    );
    expect(analyzeReadOnlyShellCommand('rg -n "foo" src').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('rg -ez src').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('uniq file.txt').allowed).toBe(true);
    expect(analyzeReadOnlyShellCommand('uniq -c -f 1 file.txt').allowed).toBe(
      true,
    );
  });

  it('blocks redirection, substitution, interpreters, mutators, and opaque wrappers', () => {
    const blocked = [
      'echo "modified" > src/config.ts',
      'echo "append" >> src/config.ts',
      'cat README.md > copy.md',
      'cat $(echo README.md)',
      'echo `id`',
      'rm src/config.ts',
      'mv a.ts b.ts',
      'cp a.ts b.ts',
      "sed -i 's/old/new/' src/app.ts",
      'sed "s/a/b/w out.txt" file.txt',
      'python script.py',
      "python3 -c \"open('x','w').write('1')\"",
      "node -e \"require('fs').writeFileSync('x','1')\"",
      'bash -c "echo hi"',
      'sh -c "cat README.md"',
      'git commit -m "oops"',
      'git push origin main',
      'git -c core.pager="rm -rf x" diff',
      'git branch -D feature',
      'find src -name "*.ts" -delete',
      'find src -exec rm {} +',
      'sort -o out.txt file.txt',
      'sort -oout.txt file.txt',
      'sort -roout.txt file.txt',
      'sort -R -o out.txt file.txt',
      'sort --out=out.txt file.txt',
      'sort --compress-program=sh file.txt',
      'sort --compress-prog=sh file.txt',
      'sort -T /tmp file.txt',
      'sort --temp=/tmp file.txt',
      './cat README.md',
      '/tmp/git status',
      'bin\\grep foo bar',
      'rg --pre=sh pattern file.ts',
      'rg --pre sh pattern file.ts',
      'rg --pre-glob="*.sh" pattern file.ts',
      'rg -z pattern file.gz',
      'rg -nz pattern file.gz',
      'rg --search-zip pattern file.gz',
      'rg --hostname-bin=sh pattern file.ts',
      'uniq in.txt out.txt',
      'uniq -c in.txt out.txt',
      'uniq -f 1 in.txt out.txt',
      'uniq -- -in.txt out.txt',
      'git status && rm src/config.ts',
      'curl https://example.com',
      'eval "ls"',
      '',
    ];
    for (const cmd of blocked) {
      expect(
        analyzeReadOnlyShellCommand(cmd).allowed,
        `expected blocked: ${cmd}`,
      ).toBe(false);
    }
  });
});

describe('analyzeVerificationCommand (evidence-based)', () => {
  it('rejects fake verification commands, wrappers, redirection, and exit masking', () => {
    const invalid = [
      'echo test',
      'echo "All tests passed"',
      'printf "vitest passed"',
      'cat test.log',
      'sh -c "npm test"',
      'bash -c "pytest"',
      'python -c "print(\'passed\')"',
      'npm test || true',
      'npm test || echo ok',
      'npm test; true',
      'npm test > out.log',
      'vitest --help',
      'tsc --version',
    ];
    for (const cmd of invalid) {
      expect(
        analyzeVerificationCommand(cmd).qualifiesAsVerification,
        `expected non-verification: ${cmd}`,
      ).toBe(false);
    }
  });

  it('recognizes structured verification commands and categories', () => {
    expect(analyzeVerificationCommand('npm test')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['test'],
      executable: 'npm',
    });
    expect(analyzeVerificationCommand('npm run build')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['build'],
    });
    expect(analyzeVerificationCommand('pnpm test')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['test'],
    });
    expect(analyzeVerificationCommand('cargo test')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['test'],
    });
    expect(analyzeVerificationCommand('pytest')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['test'],
    });
    expect(analyzeVerificationCommand('vitest run')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['test'],
    });
    expect(analyzeVerificationCommand('tsc --noEmit')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['typecheck'],
    });
    expect(
      analyzeVerificationCommand('npm run build && npm test'),
    ).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['build', 'test'],
    });
  });

  it('rejects compound shell commands that can skip or mask verification', () => {
    const invalid = [
      'echo ok || npm test',
      'true || cargo test',
      'false && npm test',
      'npm test; npm run build',
      'npm test || echo fallback',
      'npm test | grep passed',
      'npm test &',
      'npm test && false',
      'npm test && exit 0',
      'false || npm test',
      'npm test\nnpm run build',
      'npm test "unterminated',
      'npm test $(echo secrets)',
      'npm test `echo x`',
      '(npm test)',
    ];
    for (const cmd of invalid) {
      expect(
        analyzeVerificationCommand(cmd).qualifiesAsVerification,
        `expected non-verification compound: ${cmd}`,
      ).toBe(false);
    }
  });

  it('preserves legitimate single and pure-&& verification, incl. quoted operators', () => {
    expect(
      analyzeVerificationCommand('npm test && npm run build'),
    ).toMatchObject({
      qualifiesAsVerification: true,
      categories: expect.arrayContaining(['test', 'build']),
    });
    expect(
      analyzeVerificationCommand('npm test -- --grep "a|b && c;d"'),
    ).toMatchObject({ qualifiesAsVerification: true, categories: ['test'] });
    expect(
      analyzeVerificationCommand("pytest -k 'not slow; requires && db'"),
    ).toMatchObject({ qualifiesAsVerification: true, categories: ['test'] });
    expect(analyzeVerificationCommand('tsc --noEmit')).toMatchObject({
      qualifiesAsVerification: true,
      categories: ['typecheck'],
    });
  });
});
