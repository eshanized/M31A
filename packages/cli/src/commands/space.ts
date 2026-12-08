/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { Argv, CommandModule } from 'yargs';
import { z } from 'zod';
import {
  AcceptanceDecisionSchema,
  DiscoveryDepthSchema,
  EngineeringLifecycleService,
  ImpactService,
  Storage,
  WorkspaceContext,
  WorktreeService,
  getProjectRootForWorktree,
  type EngineeringStatusSummary,
} from '@m31a/core';
import { initializeOutputListenersAndFlush } from '../m31a.js';
import { exitCli } from './utils.js';

const AcceptanceTargetKindSchema = z.enum([
  'milestone',
  'work_package',
  'task',
]);

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export interface SpaceCommandContext {
  service: EngineeringLifecycleService;
  dispose: () => Promise<void>;
}

export async function createStandaloneEngineeringService(
  cwd: string = process.cwd(),
): Promise<SpaceCommandContext> {
  const projectRoot = path.resolve(await getProjectRootForWorktree(cwd));
  const storage = new Storage(projectRoot);
  await storage.initialize();
  const workspaceContext = new WorkspaceContext(projectRoot, []);
  const impactService = new ImpactService({
    workspaceContext,
    storage,
  });
  const worktreeService = new WorktreeService(projectRoot);
  const service = new EngineeringLifecycleService({
    storage,
    impactService,
    worktreeService,
  });
  return {
    service,
    dispose: async () => {
      await impactService.dispose();
    },
  };
}

export function formatSpaceStatusMarkdown(
  summary: EngineeringStatusSummary,
): string {
  const docCount = summary.inspection.existingDocuments.length;
  const reqs = Object.values(summary.runtime.requirements);
  const milestones = Object.values(summary.runtime.milestones);
  const wps = Object.values(summary.runtime.workPackages);
  const tasks = Object.values(summary.runtime.tasks);
  const validations = Object.values(summary.runtime.validations);
  const acceptances = summary.runtime.acceptances;

  const lines = [
    `# M31A Engineering Workspace — ${path.basename(summary.paths.projectRoot)}`,
    '',
    `- **Initialized:** ${summary.initialized ? 'Yes' : 'No'}`,
    `- **Workspace Dir:** \`${summary.paths.spaceDir}\``,
    `- **Runtime Store:** \`${summary.paths.runtimeEngineeringDir}\``,
    `- **Documents:** ${docCount} | **Requirements:** ${reqs.length} | **ADRs:** ${Object.keys(summary.runtime.decisions).length}`,
    `- **Milestones:** ${milestones.length} | **Work Packages:** ${wps.length} | **Tasks:** ${tasks.length}`,
    `- **Validations:** ${validations.length} (stale: ${summary.staleValidationCount}) | **Acceptances:** ${acceptances.length}`,
    `- **Consistency Findings:** ${summary.consistencyFindings.length}`,
  ];

  if (summary.inspection.conflicts.length > 0) {
    lines.push('', '## Workspace Conflicts');
    for (const conflict of summary.inspection.conflicts) {
      lines.push(`- ${conflict}`);
    }
  }

  if (summary.consistencyFindings.length > 0) {
    lines.push('', '## Consistency Findings');
    for (const finding of summary.consistencyFindings.slice(0, 10)) {
      lines.push(
        `- [${finding.severity.toUpperCase()}] ${finding.inconsistency} (${finding.affectedDocs.join(', ')})`,
      );
    }
  }

  return lines.join('\n');
}

function writeOutput(
  data: unknown,
  asJson: boolean,
  textFallback: string,
): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${textFallback}\n`);
  }
}

export const spaceCommand: CommandModule = {
  command: 'space <subcommand>',
  describe:
    'Manage M31A Engineering Workspace (.m31a/.space/) and lifecycle state.',
  builder: (yargs: Argv) =>
    yargs
      .middleware((argv) => {
        initializeOutputListenersAndFlush();
        argv['isCommand'] = true;
      })
      .command(
        'status',
        'Show Engineering Workspace and lifecycle summary',
        (y) =>
          y.option('json', {
            type: 'boolean',
            default: false,
            description: 'Emit JSON output',
          }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const summary = await ctx.service.getStatusSummary();
            writeOutput(
              summary,
              Boolean(argv['json']),
              formatSpaceStatusMarkdown(summary),
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'init',
        'Initialize .m31a/.space/ safely from repository evidence',
        (y) =>
          y
            .option('depth', {
              type: 'string',
              choices: ['lightweight', 'standard', 'comprehensive'],
              default: 'standard',
            })
            .option('goal', {
              type: 'string',
              description: 'Optional user-confirmed product objective',
            })
            .option('json', {
              type: 'boolean',
              default: false,
            }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const depth = DiscoveryDepthSchema.parse(argv['depth']);
            const goal = asOptionalString(argv['goal']);
            const result = await ctx.service.initializeProject({
              depth,
              productGoal: goal,
            });
            writeOutput(
              result,
              Boolean(argv['json']),
              `Initialized Engineering Workspace at ${result.init.spaceDir}\nCreated docs: ${result.createdDocs.join(', ') || 'none'}\nPreserved .m31a entries: ${result.init.preservedM31aEntries.join(', ') || 'none'}\nConsistency findings: ${result.consistencyFindings.length}`,
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'discover',
        'Run repository discovery without writing documents',
        (y) =>
          y
            .option('depth', {
              type: 'string',
              choices: ['lightweight', 'standard', 'comprehensive'],
              default: 'standard',
            })
            .option('json', {
              type: 'boolean',
              default: false,
            }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const report = await ctx.service.discovery.discover(
              DiscoveryDepthSchema.parse(argv['depth']),
            );
            writeOutput(
              report,
              Boolean(argv['json']),
              `Project: ${report.projectName} (${report.projectType})\nLanguages: ${report.languages.join(', ')}\nFrameworks: ${report.frameworks.join(', ') || 'none'}\nTest commands: ${report.testSignals.testCommands.join(', ') || 'none'}`,
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'consistency',
        'Run cross-document and requirement consistency checks',
        (y) => y.option('json', { type: 'boolean', default: false }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const findings =
              await ctx.service.specifications.runConsistencyChecks();
            writeOutput(
              findings,
              Boolean(argv['json']),
              findings.length === 0
                ? 'No cross-document inconsistencies detected.'
                : findings
                    .map(
                      (f) =>
                        `[${f.severity.toUpperCase()}] ${f.id}: ${f.inconsistency}`,
                    )
                    .join('\n'),
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'stale',
        'Detect stale specifications and stale validation evidence',
        (y) => y.option('json', { type: 'boolean', default: false }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const [staleSpecs, staleValidations] = await Promise.all([
              ctx.service.governance.detectStaleSpecifications(),
              ctx.service.validation.listStaleValidations(),
            ]);
            const payload = { staleSpecs, staleValidations };
            writeOutput(
              payload,
              Boolean(argv['json']),
              `Stale specs: ${staleSpecs.length}\nStale validations: ${staleValidations.length}`,
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'plan-review <planPath>',
        'Run independent bounded review on a Markdown plan file',
        (y) =>
          y
            .positional('planPath', { type: 'string', demandOption: true })
            .option('wp', { type: 'string', description: 'Work Package ID' })
            .option('json', { type: 'boolean', default: false }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const outcome = await ctx.service.planReview.reviewPlan({
              planPath: String(argv['planPath']),
              workPackageId: asOptionalString(argv['wp']),
            });
            writeOutput(outcome, Boolean(argv['json']), outcome.reportMarkdown);
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'verify [cmd..]',
        'Execute a real validation check and store fingerprinted evidence',
        (y) =>
          y
            .parserConfiguration({ 'populate--': true })
            .positional('cmd', {
              type: 'string',
              array: true,
              default: [] as string[],
            })
            .option('name', { type: 'string', default: 'cli-check' })
            .option('task', { type: 'string' })
            .option('wp', { type: 'string' })
            .option('milestone', { type: 'string' })
            .option('json', { type: 'boolean', default: false }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const cmdPos = argv.cmd.map(String);
            const dashArgs = Array.isArray(argv['--'])
              ? argv['--'].map(String)
              : [];
            const rawCmd = [...cmdPos, ...dashArgs];
            if (rawCmd.length === 0) {
              throw new Error(
                'Missing verification command. Usage: m31a space verify -- <command> [args...]',
              );
            }
            const record = await ctx.service.validation.runCheck({
              checkName: String(argv['name']),
              command: rawCmd[0],
              args: rawCmd.slice(1),
              method: 'unit_test',
              taskId: asOptionalString(argv['task']),
              workPackageId: asOptionalString(argv['wp']),
              milestoneId: asOptionalString(argv['milestone']),
            });
            writeOutput(
              record,
              Boolean(argv['json']),
              `Validation ${record.id} (${record.checkName}): ${record.outcome} (exitCode=${record.exitCode}, fingerprint=${record.fingerprint.digest.slice(0, 12)})`,
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .command(
        'accept <targetKind> <targetId> <decision>',
        'Record explicit human acceptance decision',
        (y) =>
          y
            .positional('targetKind', {
              choices: ['milestone', 'work_package', 'task'],
              demandOption: true,
            })
            .positional('targetId', { type: 'string', demandOption: true })
            .positional('decision', {
              choices: [
                'accepted',
                'rejected',
                'changes_requested',
                'partially_accepted',
                'not_applicable',
              ],
              demandOption: true,
            })
            .option('reviewer', {
              type: 'string',
              demandOption: true,
            })
            .option('rationale', {
              type: 'string',
              demandOption: true,
            })
            .option('unmet', {
              type: 'string',
              array: true,
            })
            .option('json', { type: 'boolean', default: false }),
        async (argv) => {
          const ctx = await createStandaloneEngineeringService();
          try {
            const res = await ctx.service.acceptance.recordAcceptance({
              targetKind: AcceptanceTargetKindSchema.parse(argv['targetKind']),
              targetId: String(argv['targetId']),
              decision: AcceptanceDecisionSchema.parse(argv['decision']),
              reviewer: String(argv['reviewer']),
              rationale: String(argv['rationale']),
              unmetCriteria: Array.isArray(argv['unmet'])
                ? argv['unmet'].map(String)
                : undefined,
            });
            writeOutput(
              res,
              Boolean(argv['json']),
              `Recorded ${res.acceptance.id} (${res.acceptance.decision}) on ${res.acceptance.targetId}. Gap-closure WPs created: ${res.gapClosureWorkPackages.map((w) => w.id).join(', ') || 'none'}`,
            );
          } finally {
            await ctx.dispose();
          }
          await exitCli();
        },
      )
      .demandCommand(
        1,
        'Specify a space subcommand (status, init, discover, consistency, stale, plan-review, verify, accept).',
      )
      .version(false),
  handler: () => {},
};
