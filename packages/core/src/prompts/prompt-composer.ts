import { renderCoreAgentContract } from './prompt-contract.js';
import { renderTaskIntelligence } from './task-intelligence.js';
import { renderExecutionStrategy } from './execution-strategy.js';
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
}

export function composePrimaryPrompt({
  interactive,
  legacySections,
  runtimeContext = [],
}: PrimaryPromptSections): string {
  const context = runtimeContext
    .filter((section) => section.content.trim().length > 0)
    .map(renderPromptContextSection)
    .join('\n\n');

  return [
    renderCoreAgentContract(interactive),
    renderRuntimePrecedence(),
    renderTaskIntelligence(),
    renderExecutionStrategy(),
    renderSpecialistInterface(),
    context,
    legacySections,
  ]
    .filter((section) => section.trim().length > 0)
    .join('\n\n');
}
