/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { ToolDefinition } from './types.js';
import {
  SPACE_MANAGE_TOOL_NAME,
  SPACE_QUERY_TOOL_NAME,
  SPACE_VALIDATE_TOOL_NAME,
} from '../tool-names.js';

export const SPACE_QUERY_DEFINITION: ToolDefinition = {
  base: {
    name: SPACE_QUERY_TOOL_NAME,
    description:
      'Reads and inspects the project Engineering Workspace (.m31a/.space/) and operational engineering lifecycle state (specifications, research records, ADRs, milestones, Work Packages, canonical tasks, ready/blocked work, validation evidence, acceptance history, and consistency/staleness checks). Read-only.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'status',
            'discover',
            'list_docs',
            'read_doc',
            'consistency_check',
            'stale_specs',
            'list_research',
            'list_decisions',
            'list_milestones',
            'list_work_packages',
            'list_tasks',
            'ready_work',
            'plan_batch',
            'milestone_status',
            'stale_validations',
            'acceptance_history',
          ],
          description: 'Read-only Engineering Workspace query action.',
        },
        path: {
          type: 'string',
          description:
            'Relative path inside .m31a/.space/ for read_doc (e.g. "product/PRD.md").',
        },
        depth: {
          type: 'string',
          enum: ['lightweight', 'standard', 'comprehensive'],
          description: 'Discovery depth for discover action.',
        },
        milestone_id: {
          type: 'string',
          description: 'Milestone ID for milestone_status.',
        },
        work_package_id: {
          type: 'string',
          description: 'Filter tasks by Work Package ID.',
        },
        target_id: {
          type: 'string',
          description: 'Filter acceptance history by target ID.',
        },
      },
      required: ['action'],
    },
  },
};

export const SPACE_MANAGE_DEFINITION: ToolDefinition = {
  base: {
    name: SPACE_MANAGE_TOOL_NAME,
    description:
      'Manages the project Engineering Workspace (.m31a/.space/) and operational lifecycle: safe initialization, specifications, requirements, research records, ADRs, milestones, Work Packages, independent plan review, canonical tasks, and explicit human acceptance.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'init',
            'upsert_doc',
            'transition_doc',
            'register_requirement',
            'record_research',
            'create_adr',
            'approve_adr',
            'supersede_adr',
            'upsert_milestone',
            'create_work_package',
            'review_plan',
            'create_task',
            'transition_task',
            'retry_task',
            'recover_runs',
            'sync_tracker',
            'record_acceptance',
          ],
          description: 'Engineering Workspace management action.',
        },
        payload: {
          type: 'object',
          description:
            'Structured action payload matching the selected action.',
        },
      },
      required: ['action'],
    },
  },
};

export const SPACE_VALIDATE_DEFINITION: ToolDefinition = {
  base: {
    name: SPACE_VALIDATE_TOOL_NAME,
    description:
      'Executes real validation checks, computes deterministic source/test/config fingerprints, detects stale evidence, and verifies canonical tasks using independent validation evidence.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['run_check', 'verify_task', 'check_staleness'],
          description: 'Validation action to perform.',
        },
        check_name: {
          type: 'string',
          description: 'Human-readable check name (for run_check).',
        },
        command: {
          type: 'string',
          description: 'Command to execute (for run_check).',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional argument array for direct process execution.',
        },
        method: {
          type: 'string',
          enum: [
            'static_analysis',
            'typecheck',
            'lint',
            'unit_test',
            'integration_test',
            'system_test',
            'regression_test',
            'build',
            'api_contract',
            'security_check',
            'performance_check',
            'manual',
            'verifier_inspection',
          ],
          description: 'Validation method category.',
        },
        task_id: {
          type: 'string',
          description: 'Canonical task ID.',
        },
        work_package_id: {
          type: 'string',
          description: 'Work Package ID.',
        },
        milestone_id: {
          type: 'string',
          description: 'Milestone ID.',
        },
        verifier_id: {
          type: 'string',
          description: 'Independent verifier identity.',
        },
        input_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Additional paths to include in deterministic fingerprint.',
        },
        skip_reason: {
          type: 'string',
          description:
            'Explicit skip reason (recorded as skipped, never passed).',
        },
      },
      required: ['action'],
    },
  },
};
