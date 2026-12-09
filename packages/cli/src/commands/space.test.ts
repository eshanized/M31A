/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import React, { act } from 'react';
import yargs from 'yargs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@m31a/core';
import {
  createStandaloneEngineeringService,
  formatSpaceStatusMarkdown,
  spaceCommand,
} from './space.js';
import { spaceSlashCommand } from '../ui/commands/spaceCommand.js';
import { SpaceCommand } from '../acp/commands/space.js';
import { EngineeringSpaceDialog } from '../ui/components/EngineeringSpaceDialog.js';
import { renderWithProviders } from '../test-utils/render.js';
import { waitFor } from '../test-utils/async.js';

vi.mock('./utils.js', () => ({
  exitCli: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../m31a.js', () => ({
  initializeOutputListenersAndFlush: vi.fn(),
}));

describe('M31A Engineering Workspace CLI, TUI & ACP Integration', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-cli-space-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'cli-repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(projectDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(projectDir, 'package.json'),
      '{"name":"cli-repo","version":"1.0.0","scripts":{"test":"vitest run"}}\n',
      'utf8',
    );
    vi.stubEnv('M31A_HOME', homeDir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    // Windows keeps files locked while child processes and AV scanners
    // release handles; retry for several seconds (with rm's own internal
    // Windows busy-retry) instead of failing teardown with EBUSY.
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        await fs.promises.rm(tempRoot, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        });
        break;
      } catch (err) {
        if (attempt === 14) throw err;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  });

  it('covers standalone CLI helpers and all yargs space subcommands (text and --json)', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    const runYargs = async (args: string[]) => {
      await yargs(args)
        .command(spaceCommand)
        .fail((msg, err) => {
          throw err ?? new Error(msg);
        })
        .parseAsync();
    };

    // handler no-op check
    await spaceCommand.handler({} as never);

    // Pre-init status + uninitialized format
    await runYargs(['space', 'status']);
    await runYargs(['space', 'status', '--json']);

    // init text & json
    await runYargs([
      'space',
      'init',
      '--depth',
      'lightweight',
      '--goal',
      'CLI test goal',
    ]);
    await runYargs(['space', 'init', '--depth', 'standard', '--json']);

    // discover text & json
    await runYargs(['space', 'discover', '--depth', 'lightweight']);
    await runYargs(['space', 'discover', '--depth', 'standard', '--json']);

    // consistency + stale
    await runYargs(['space', 'consistency']);
    await runYargs(['space', 'consistency', '--json']);
    await runYargs(['space', 'stale']);
    await runYargs(['space', 'stale', '--json']);

    // plan-review
    const planPath = path.join(projectDir, 'cli-plan.md');
    await fs.promises.writeFile(
      planPath,
      '# CLI Plan\n\n- PRD-001\n\n## Testing\n- vitest run\n',
      'utf8',
    );
    await runYargs(['space', 'plan-review', planPath]);
    await runYargs([
      'space',
      'plan-review',
      planPath,
      '--wp',
      'WP-NONE',
      '--json',
    ]);

    // verify + accept + milestone/wp setup via standalone service
    const ctx = await createStandaloneEngineeringService(projectDir);
    try {
      const ms = await ctx.service.delivery.createOrUpdateMilestone({
        title: 'CLI Milestone',
        objective: 'O',
        rationale: 'R',
        requirementIds: ['PRD-001'],
      });
      const wp = await ctx.service.delivery.createWorkPackage({
        title: 'CLI WP',
        objective: 'O',
        scope: 'S',
        deliverables: ['package.json'],
        milestoneId: ms.id,
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['package.json'],
        acceptanceCriteria: [
          { description: 'Passes', verificationMethod: 'unit_test' },
        ],
      });
      const task = await ctx.service.tasks.createTask({
        workPackageId: wp.id,
        title: 'CLI Task',
        description: 'D',
        ownedPaths: ['package.json'],
      });

      await runYargs([
        'space',
        'verify',
        '--name',
        'node-ok',
        '--task',
        task.id,
        '--wp',
        wp.id,
        '--milestone',
        ms.id,
        '--',
        process.execPath,
        '-e',
        'console.log("ok")',
      ]);
      await runYargs([
        'space',
        'verify',
        '--json',
        '--',
        process.execPath,
        '-e',
        'console.log("ok2")',
      ]);

      await runYargs([
        'space',
        'accept',
        'work_package',
        wp.id,
        'changes_requested',
        '--reviewer',
        'qa-user',
        '--rationale',
        'Need extra check',
        '--unmet',
        'Add CLI doc',
      ]);
      await runYargs([
        'space',
        'accept',
        'milestone',
        ms.id,
        'partially_accepted',
        '--reviewer',
        'qa-user',
        '--rationale',
        'Partial',
        '--json',
      ]);

      // Status with conflicts + consistency findings in markdown
      await fs.promises.writeFile(
        path.join(ctx.service.paths.spaceDir, 'product', 'UNTRACKED.md'),
        '# Untracked user file',
        'utf8',
      );
      const summary = await ctx.service.getStatusSummary();
      const md = formatSpaceStatusMarkdown(summary);
      expect(md).toContain('Workspace Conflicts');
      expect(md).toContain('Consistency Findings');
    } finally {
      await ctx.dispose();
    }

    // Also test clean consistency (0 findings), verify without '--', and real git repo discovery
    const cleanDir = path.join(tempRoot, 'clean-repo');
    await fs.promises.mkdir(cleanDir, { recursive: true });
    execFileSync('git', ['init'], { cwd: cleanDir });
    vi.spyOn(process, 'cwd').mockReturnValue(cleanDir);
    await runYargs(['space', 'consistency']);
    await expect(runYargs(['space', 'verify', '--json'])).rejects.toThrow(
      /Missing verification command/,
    );
    await runYargs(['space', 'discover']);
    await runYargs(['space', 'verify', process.execPath]);
    await runYargs(['space', 'init']);
    await runYargs(['space', 'stale']);

    expect(stdoutSpy).toHaveBeenCalled();
  });

  it('covers /space slash command, ACP SpaceCommand, and all EngineeringSpaceDialog tabs and keys', async () => {
    const config = new Config({
      sessionId: 'cli-space-session',
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();

    try {
      const noConfigCtx = {
        services: {},
        ui: { addItem: vi.fn(), removeComponent: vi.fn() },
      } as unknown as Parameters<
        NonNullable<typeof spaceSlashCommand.action>
      >[0];

      const fakeCtx = {
        services: { agentContext: { config } },
        ui: { addItem: vi.fn(), removeComponent: vi.fn() },
      } as unknown as Parameters<
        NonNullable<typeof spaceSlashCommand.action>
      >[0];

      // Missing config checks across all subcommands & root action
      for (const sub of spaceSlashCommand.subCommands ?? []) {
        const res = await sub.action!(noConfigCtx, '');
        expect(res).toMatchObject({ type: 'message', messageType: 'error' });
      }
      expect(await spaceSlashCommand.action!(noConfigCtx, '')).toMatchObject({
        type: 'message',
        messageType: 'error',
      });

      // Empty summary rendering (pre-init)
      const emptySummary = await config
        .getEngineeringService()
        .getStatusSummary();
      const emptyDialog = await renderWithProviders(
        React.createElement(EngineeringSpaceDialog, {
          summary: emptySummary,
          onClose: vi.fn(),
        }),
      );
      expect(emptyDialog.lastFrame()).toContain('Not Initialized');
      act(() => {
        emptyDialog.stdin.write('\t');
      });
      await waitFor(() =>
        expect(emptyDialog.lastFrame()).toContain(
          'No documents in .m31a/.space/',
        ),
      );
      act(() => {
        emptyDialog.stdin.write('l');
      });
      await waitFor(() =>
        expect(emptyDialog.lastFrame()).toContain(
          'No canonical engineering tasks',
        ),
      );
      act(() => {
        emptyDialog.stdin.write('l');
      });
      await waitFor(() =>
        expect(emptyDialog.lastFrame()).toContain('No validation evidence'),
      );
      emptyDialog.unmount();

      // /space init + status + consistency + stale + view + root usage + interactive view
      const initSub = spaceSlashCommand.subCommands!.find(
        (c) => c.name === 'init',
      )!;
      expect(await initSub.action!(fakeCtx, 'lightweight')).toMatchObject({
        type: 'message',
        messageType: 'info',
      });
      expect(await initSub.action!(fakeCtx, 'unknown-depth')).toMatchObject({
        type: 'message',
        messageType: 'info',
      });

      const origGetEng = config.getEngineeringService.bind(config);
      vi.spyOn(config, 'getEngineeringService').mockImplementationOnce(() => {
        throw new Error('init error');
      });
      expect(await initSub.action!(fakeCtx, 'standard')).toMatchObject({
        type: 'message',
        messageType: 'error',
      });
      config.getEngineeringService = origGetEng;

      for (const name of ['status', 'consistency', 'stale', 'view']) {
        const sub = spaceSlashCommand.subCommands!.find(
          (c) => c.name === name,
        )!;
        const res = await sub.action!(fakeCtx, '');
        expect(res).toBeDefined();
      }

      expect(await spaceSlashCommand.action!(fakeCtx, '')).toMatchObject({
        type: 'message',
        messageType: 'info',
      });
      expect(await spaceSlashCommand.action!(fakeCtx, 'help')).toMatchObject({
        type: 'message',
        messageType: 'info',
      });
      vi.spyOn(config, 'isInteractive').mockReturnValue(true);
      const interactiveRes = await spaceSlashCommand.action!(fakeCtx, '');
      expect(interactiveRes).toMatchObject({ type: 'custom_dialog' });

      if (
        interactiveRes &&
        typeof interactiveRes === 'object' &&
        'component' in interactiveRes
      ) {
        const props = (
          interactiveRes.component as React.ReactElement<{
            onClose: () => void;
          }>
        ).props;
        props.onClose();
      }
      const viewRes = await spaceSlashCommand.subCommands!.find(
        (c) => c.name === 'view',
      )!.action!(fakeCtx, '');
      if (viewRes && typeof viewRes === 'object' && 'component' in viewRes) {
        const props = (
          viewRes.component as React.ReactElement<{ onClose: () => void }>
        ).props;
        props.onClose();
      }

      // Clean consistency (0 findings) via slash command
      const cleanConfig = new Config({
        sessionId: 'cli-space-clean',
        targetDir: tempRoot,
        cwd: tempRoot,
        debugMode: false,
        model: 'meta/llama-3.1-70b-instruct',
        interactive: false,
      });
      await cleanConfig.initialize();
      try {
        const cleanCtx = {
          services: { agentContext: { config: cleanConfig } },
          ui: { addItem: vi.fn(), removeComponent: vi.fn() },
        } as unknown as Parameters<
          NonNullable<typeof spaceSlashCommand.action>
        >[0];
        const cleanCons = await spaceSlashCommand.subCommands!.find(
          (c) => c.name === 'consistency',
        )!.action!(cleanCtx, '');
        expect(cleanCons).toMatchObject({
          type: 'message',
          content: 'No cross-document inconsistencies detected.',
        });
      } finally {
        await cleanConfig.dispose();
      }

      // ACP SpaceCommand: init (lightweight + default) + status
      const acpCmd = new SpaceCommand();
      const acpInit = await acpCmd.execute(
        { agentContext: { config } } as unknown as Parameters<
          SpaceCommand['execute']
        >[0],
        ['init', 'lightweight'],
      );
      expect(acpInit.name).toBe('space');
      const acpInitDefault = await acpCmd.execute(
        { agentContext: { config } } as unknown as Parameters<
          SpaceCommand['execute']
        >[0],
        ['init'],
      );
      expect(acpInitDefault.name).toBe('space');
      const acpStatus = await acpCmd.execute({
        agentContext: { config },
      } as unknown as Parameters<SpaceCommand['execute']>[0]);
      expect(acpStatus.name).toBe('space');

      // Populated EngineeringSpaceDialog across all 4 tabs + keyboard nav
      const svc = config.getEngineeringService();
      await svc.governance.createDecision({
        title: 'TUI ADR',
        context: 'C',
        problem: 'P',
        alternatives: [],
        decision: 'D',
        rationale: 'R',
      });
      const ms = await svc.delivery.createOrUpdateMilestone({
        title: 'TUI MS',
        objective: 'O',
        rationale: 'R',
        requirementIds: ['PRD-001'],
      });
      const wp = await svc.delivery.createWorkPackage({
        title: 'TUI WP',
        objective: 'O',
        scope: 'S',
        deliverables: ['package.json'],
        milestoneId: ms.id,
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['package.json'],
        acceptanceCriteria: [{ description: 'OK', verificationMethod: 'test' }],
      });
      const task = await svc.tasks.createTask({
        workPackageId: wp.id,
        title: 'TUI Task',
        description: 'D',
        ownedPaths: ['package.json'],
      });
      await svc.validation.runCheck({
        checkName: 'pass-check',
        command: process.execPath,
        args: ['-e', 'console.log(1)'],
        method: 'unit_test',
        taskId: task.id,
      });
      await svc.validation.runCheck({
        checkName: 'fail-check',
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
        method: 'unit_test',
        taskId: task.id,
      });
      await svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: ms.id,
        decision: 'accepted',
        reviewer: 'tui-reviewer',
        rationale: 'Looks good',
      });
      // Mutate package.json so prior validations become stale for /space stale
      await fs.promises.writeFile(
        path.join(projectDir, 'package.json'),
        '{"name":"cli-repo","version":"1.0.1"}\n',
        'utf8',
      );
      const staleSub = spaceSlashCommand.subCommands!.find(
        (c) => c.name === 'stale',
      )!;
      const staleMsg = await staleSub.action!(fakeCtx, '');
      expect(staleMsg).toMatchObject({ type: 'message', messageType: 'info' });

      // Put unstructured doc at top of list so it falls within slice(0, 10)
      await fs.promises.writeFile(
        path.join(svc.paths.spaceDir, '00_RAW.md'),
        '# Raw',
        'utf8',
      );

      const populatedSummary = await svc.getStatusSummary();
      const onClose = vi.fn();
      const popDialog = await renderWithProviders(
        React.createElement(EngineeringSpaceDialog, {
          summary: populatedSummary,
          onClose,
        }),
      );
      expect(popDialog.lastFrame()).toContain('Initialized');

      act(() => {
        popDialog.stdin.write('l');
      });
      await waitFor(() => expect(popDialog.lastFrame()).toContain('TUI ADR'));
      act(() => {
        popDialog.stdin.write('l');
      });
      await waitFor(() => expect(popDialog.lastFrame()).toContain('TUI Task'));
      act(() => {
        popDialog.stdin.write('l');
      });
      await waitFor(() =>
        expect(popDialog.lastFrame()).toContain('tui-reviewer'),
      );
      act(() => {
        popDialog.stdin.write('h');
      });
      await waitFor(() => expect(popDialog.lastFrame()).toContain('TUI Task'));
      act(() => {
        popDialog.stdin.write('x');
      });
      expect(onClose).not.toHaveBeenCalled();
      act(() => {
        popDialog.stdin.write('q');
      });
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      popDialog.unmount();
    } finally {
      await config.dispose();
    }
  });
});
