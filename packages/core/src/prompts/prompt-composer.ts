import {
  renderCoreAgentContract,
  type CoreAgentContractOptions,
} from './prompt-contract.js';
import {
  renderTaskIntelligence,
  type TaskProfile,
} from './task-intelligence.js';
import { renderExecutionStrategy } from './execution-strategy.js';
import {
  renderEngineeringWorkspaceProtocol,
  type EngineeringWorkspacePromptOptions,
} from './engineering-workspace.js';
import {
  renderPromptContextSection,
  renderRuntimePrecedence,
  type PromptContextSection,
} from './prompt-context.js';
import { renderSpecialistInterface } from './specialist-contract.js';

export interface PrimaryPromptSections {
  interactive: boolean;
  legacySections: string;
  runtimeContext?: PromptContextSection[];
  engineeringWorkspace?: EngineeringWorkspacePromptOptions;
  /** Active task profile, when known; drives the clarification assessment. */
  taskProfile?: TaskProfile;
  /** Capability/interactivity overrides for the clarification protocol. */
  clarification?: CoreAgentContractOptions;
}

export function composePrimaryPrompt({
  interactive,
  legacySections,
  runtimeContext = [],
  engineeringWorkspace,
  taskProfile,
  clarification,
}: PrimaryPromptSections): string {
  const context = runtimeContext
    .filter((section) => section.content.trim().length > 0)
    .map(renderPromptContextSection)
    .join('\n\n');

  return [
    renderCoreAgentContract(interactive, clarification),
    renderRuntimePrecedence(),
    renderTaskIntelligence(taskProfile),
    renderExecutionStrategy(),
    renderEngineeringWorkspaceProtocol(engineeringWorkspace),
    renderSpecialistInterface(),
    context,
    legacySections,
  ]
    .filter((section) => section.trim().length > 0)
    .join('\n\n');
}
