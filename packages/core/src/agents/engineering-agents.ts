/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { z } from 'zod';
import { ThinkingLevel } from '@m31a/genai';
import type { Config } from '../config/config.js';
import { resolveInheritedAgentModel } from './utils.js';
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
import {
  buildEngineeringPlanReviewerPrompt,
  buildEngineeringResearcherPrompt,
  buildEngineeringVerifierPrompt,
} from '../prompts/specialists/engineering.js';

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

function resolveEffectiveSpecialistTools(
  config: Config,
  declaredTools: readonly string[],
): string[] {
  try {
    const registry = config.getToolRegistry?.();
    const registered = registry?.getAllToolNames?.();
    if (!registered || registered.length === 0) {
      return [...declaredTools];
    }
    const registeredSet = new Set(registered);
    return declaredTools.filter((name) => registeredSet.has(name));
  } catch {
    return [...declaredTools];
  }
}

export const EngineeringResearcherAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringResearchOutputSchema> => {
  const model = resolveInheritedAgentModel(_config);
  const defaultTools = [
    LS_TOOL_NAME,
    READ_FILE_TOOL_NAME,
    GLOB_TOOL_NAME,
    GREP_TOOL_NAME,
    IMPACT_ANALYSIS_TOOL_NAME,
    LSP_TOOL_NAME,
    SPACE_QUERY_TOOL_NAME,
  ] as const;

  return {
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
      model,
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
      tools: [...defaultTools],
    },
    get promptConfig() {
      const effectiveTools = resolveEffectiveSpecialistTools(
        _config,
        defaultTools,
      );
      return {
        query:
          'Investigate the repository and Engineering Workspace for:\n<objective>\n${objective}\n</objective>',
        systemPrompt: buildEngineeringResearcherPrompt(effectiveTools),
      };
    },
  };
};

export const EngineeringPlanReviewerAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringPlanReviewOutputSchema> => {
  const model = resolveInheritedAgentModel(_config);
  const defaultTools = [
    LS_TOOL_NAME,
    READ_FILE_TOOL_NAME,
    GLOB_TOOL_NAME,
    GREP_TOOL_NAME,
    IMPACT_ANALYSIS_TOOL_NAME,
    SPACE_QUERY_TOOL_NAME,
  ] as const;

  return {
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
      model,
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
      tools: [...defaultTools],
    },
    get promptConfig() {
      const effectiveTools = resolveEffectiveSpecialistTools(
        _config,
        defaultTools,
      );
      return {
        query:
          'Independently review plan at `${planPath}` against `.m31a/.space/` specifications and actual codebase reality. Objective context: ${objective}',
        systemPrompt: buildEngineeringPlanReviewerPrompt(effectiveTools),
      };
    },
  };
};

export const EngineeringVerifierAgent = (
  _config: Config,
): LocalAgentDefinition<typeof EngineeringVerifierOutputSchema> => {
  const model = resolveInheritedAgentModel(_config);
  const defaultTools = [
    LS_TOOL_NAME,
    READ_FILE_TOOL_NAME,
    GLOB_TOOL_NAME,
    GREP_TOOL_NAME,
    GIT_STATUS_TOOL_NAME,
    GIT_DIFF_TOOL_NAME,
    IMPACT_ANALYSIS_TOOL_NAME,
    SPACE_QUERY_TOOL_NAME,
    SPACE_VALIDATE_TOOL_NAME,
  ] as const;

  return {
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
      model,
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
      tools: [...defaultTools],
    },
    get promptConfig() {
      const effectiveTools = resolveEffectiveSpecialistTools(
        _config,
        defaultTools,
      );
      return {
        query: effectiveTools.includes(SPACE_VALIDATE_TOOL_NAME)
          ? 'Independently verify task `${taskId}` by inspecting repository changes and running real checks via space_validate.'
          : 'Independently verify task `${taskId}` by inspecting repository changes and available validation evidence.',
        systemPrompt: buildEngineeringVerifierPrompt(effectiveTools),
      };
    },
  };
};
