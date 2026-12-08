/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { z } from 'zod';
import { ThinkingLevel } from '@m31a/genai';
import type { Config } from '../config/config.js';
import { DEFAULT_M31A_MODEL } from '../config/models.js';
import {
  GIT_DIFF_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LS_TOOL_NAME,
  LSP_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SPACE_QUERY_TOOL_NAME,
  SPACE_VALIDATE_TOOL_NAME,
} from '../tools/tool-names.js';
import type { LocalAgentDefinition } from './types.js';

const EngineeringResearchOutputSchema = z.object({
  objective: z.string(),
  filesInspected: z.array(z.string()),
  findings: z.array(z.string()),
  alternatives: z.array(z.string()),
  risks: z.array(z.string()),
  openQuestions: z.array(z.string()),
  confidence: z.enum(['high', 'medium', 'low']),
});

const EngineeringPlanReviewOutputSchema = z.object({
  passed: z.boolean(),
  summary: z.string(),
  findings: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      affectedRequirements: z.array(z.string()),
      evidence: z.string(),
      explanation: z.string(),
      correctiveInstruction: z.string(),
    }),
  ),
});

const EngineeringVerifierOutputSchema = z.object({
  verified: z.boolean(),
  summary: z.string(),
  checksExecuted: z.array(
    z.object({
      name: z.string(),
      outcome: z.enum([
        'passed',
        'failed',
        'skipped',
        'unavailable',
        'inconclusive',
      ]),
      evidence: z.string(),
    }),
  ),
  remainingRisks: z.array(z.string()),
});

export const EngineeringResearcherAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringResearchOutputSchema> => ({
  name: 'engineering_researcher',
  kind: 'local',
  promptInheritance: 'shared-core',
  displayName: 'Engineering Researcher',
  description:
    'Investigates repository architecture, dependencies, and Engineering Workspace specifications using read-only tools to produce evidence-backed research findings.',
  inputConfig: {
    inputSchema: {
      type: 'object',
      properties: {
        objective: {
          type: 'string',
          description:
            'Research objective and specific questions to investigate.',
        },
      },
      required: ['objective'],
    },
  },
  outputConfig: {
    outputName: 'research_report',
    description: 'Structured evidence-backed research report.',
    schema: EngineeringResearchOutputSchema,
  },
  processOutput: (output) => JSON.stringify(output, null, 2),
  modelConfig: {
    model: DEFAULT_M31A_MODEL,
    generateContentConfig: {
      temperature: 0.1,
      topP: 0.95,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
    },
  },
  runConfig: {
    maxTimeMinutes: 10,
    maxTurns: 40,
  },
  toolConfig: {
    tools: [
      LS_TOOL_NAME,
      READ_FILE_TOOL_NAME,
      GLOB_TOOL_NAME,
      GREP_TOOL_NAME,
      IMPACT_ANALYSIS_TOOL_NAME,
      LSP_TOOL_NAME,
      SPACE_QUERY_TOOL_NAME,
    ],
  },
  promptConfig: {
    query:
      'Investigate the repository and Engineering Workspace for:\n<objective>\n${objective}\n</objective>',
    systemPrompt:
      'You are the M31A Engineering Researcher. Only report facts directly observed in files, impact graphs, LSP, or workspace specifications. Distinguish observed evidence from assumptions and open questions. When finished, call complete_task with research_report.',
  },
});

export const EngineeringPlanReviewerAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringPlanReviewOutputSchema> => ({
  name: 'engineering_plan_reviewer',
  kind: 'local',
  promptInheritance: 'shared-core',
  displayName: 'Engineering Plan Reviewer',
  description:
    'Independently reviews engineering plans for specification coverage, requirement traceability, architecture consistency, security, dependencies, and testing completeness.',
  inputConfig: {
    inputSchema: {
      type: 'object',
      properties: {
        planPath: {
          type: 'string',
          description: 'Path to the plan file to review.',
        },
        objective: {
          type: 'string',
          description: 'Target objective or Work Package context.',
        },
      },
      required: ['planPath'],
    },
  },
  outputConfig: {
    outputName: 'review_report',
    description: 'Structured independent plan review report.',
    schema: EngineeringPlanReviewOutputSchema,
  },
  processOutput: (output) => JSON.stringify(output, null, 2),
  modelConfig: {
    model: DEFAULT_M31A_MODEL,
    generateContentConfig: {
      temperature: 0.1,
      topP: 0.95,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
    },
  },
  runConfig: {
    maxTimeMinutes: 8,
    maxTurns: 30,
  },
  toolConfig: {
    tools: [
      LS_TOOL_NAME,
      READ_FILE_TOOL_NAME,
      GLOB_TOOL_NAME,
      GREP_TOOL_NAME,
      IMPACT_ANALYSIS_TOOL_NAME,
      SPACE_QUERY_TOOL_NAME,
    ],
  },
  promptConfig: {
    query:
      'Independently review plan at `${planPath}` against `.m31a/.space/` specifications and actual codebase reality. Objective context: ${objective}',
    systemPrompt:
      'You are the M31A Independent Plan Reviewer. Do not trust claims without verifying files, requirements, ADRs, and test strategies. Report concrete findings with severity, evidence, affected requirements, and corrective instructions. Call complete_task with review_report.',
  },
});

export const EngineeringVerifierAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringVerifierOutputSchema> => ({
  name: 'engineering_verifier',
  kind: 'local',
  promptInheritance: 'shared-core',
  displayName: 'Engineering Verifier',
  description:
    'Independently verifies implemented changes against requirements and acceptance criteria by inspecting actual diffs and executing validation checks.',
  inputConfig: {
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description:
            'Canonical engineering task ID or Work Package ID to verify.',
        },
      },
      required: ['taskId'],
    },
  },
  outputConfig: {
    outputName: 'verification_report',
    description: 'Structured verification evidence report.',
    schema: EngineeringVerifierOutputSchema,
  },
  processOutput: (output) => JSON.stringify(output, null, 2),
  modelConfig: {
    model: DEFAULT_M31A_MODEL,
    generateContentConfig: {
      temperature: 0.1,
      topP: 0.95,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
    },
  },
  runConfig: {
    maxTimeMinutes: 10,
    maxTurns: 30,
  },
  toolConfig: {
    tools: [
      LS_TOOL_NAME,
      READ_FILE_TOOL_NAME,
      GLOB_TOOL_NAME,
      GREP_TOOL_NAME,
      GIT_STATUS_TOOL_NAME,
      GIT_DIFF_TOOL_NAME,
      IMPACT_ANALYSIS_TOOL_NAME,
      SPACE_QUERY_TOOL_NAME,
      SPACE_VALIDATE_TOOL_NAME,
    ],
  },
  promptConfig: {
    query:
      'Independently verify task `${taskId}` by inspecting repository changes and running real checks via space_validate.',
    systemPrompt:
      'You are the M31A Independent Verifier. Never trust an executor self-report. Inspect actual code diffs and execute real checks using space_validate. Never mark skipped or unavailable checks as passed. Call complete_task with verification_report.',
  },
});
