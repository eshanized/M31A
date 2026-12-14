import type { LocalAgentDefinition } from './types.js';
import {
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  LS_TOOL_NAME,
  READ_FILE_TOOL_NAME,
} from '../tools/tool-names.js';
import { resolveInheritedAgentModel } from './utils.js';
import { z } from 'zod';
import type { Config } from '../config/config.js';
import { ThinkingLevel } from '@m31a/genai';
import { buildCodebaseInvestigatorPrompt } from '../prompts/specialists/codebase-investigator.js';

// Define a type that matches the outputConfig schema for type safety.
const CodebaseInvestigationReportSchema = z.object({
  SummaryOfFindings: z
    .string()
    .describe(
      "A summary of the investigation's conclusions and insights for the main agent.",
    ),
  ExplorationTrace: z
    .array(z.string())
    .describe(
      'A list of observable actions and tools used during the investigation.',
    ),
  RelevantLocations: z
    .array(
      z.object({
        FilePath: z.string(),
        Reasoning: z.string(),
        KeySymbols: z.array(z.string()),
      }),
    )
    .describe('A list of relevant files and the key symbols within them.'),
});

/**
 * A Proof-of-Concept subagent specialized in analyzing codebase structure,
 * dependencies, and technologies.
 */
export const CodebaseInvestigatorAgent = (
  _config: Config,
): LocalAgentDefinition<typeof CodebaseInvestigationReportSchema> => {
  const model = resolveInheritedAgentModel(_config);

  const listCommand =
    process.platform === 'win32'
      ? '`dir /s` (CMD) or `Get-ChildItem -Recurse` (PowerShell)'
      : '`ls -R`';

  return {
    name: 'codebase_investigator',
    kind: 'local',
    promptInheritance: 'shared-core',
    displayName: 'Codebase Investigator Agent',
    description:
      `The specialized tool for codebase analysis, architectural mapping, and understanding system-wide dependencies. ` +
      `Invoke this tool for tasks like vague requests, bug root-cause analysis, system refactoring, comprehensive feature implementation or to answer questions about the codebase that require investigation. ` +
      `It returns a structured report with key file paths, symbols, and actionable architectural insights.`,
    inputConfig: {
      inputSchema: {
        type: 'object',
        properties: {
          objective: {
            type: 'string',
            description: `A comprehensive and detailed description of the user's ultimate goal.
          You must include original user's objective as well as questions and any extra context and questions you may have.`,
          },
        },
        required: ['objective'],
      },
    },
    outputConfig: {
      outputName: 'report',
      description: 'The final investigation report as a JSON object.',
      schema: CodebaseInvestigationReportSchema,
    },

    // The 'output' parameter is now strongly typed as CodebaseInvestigationReportSchema
    processOutput: (output) => JSON.stringify(output, null, 2),

    modelConfig: {
      model,
      generateContentConfig: {
        temperature: 0.1,
        topP: 0.95,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.HIGH,
        },
      },
    },

    runConfig: {
      maxTimeMinutes: 10,
      maxTurns: 50,
    },

    toolConfig: {
      // Grant access only to read-only tools.
      tools: [
        LS_TOOL_NAME,
        READ_FILE_TOOL_NAME,
        GLOB_TOOL_NAME,
        GREP_TOOL_NAME,
      ],
    },

    promptConfig: {
      query: `Your task is to do a deep investigation of the codebase to find all relevant files, code locations, architectural mental map and insights to solve  for the following user objective:
<objective>
\${objective}
</objective>`,
      systemPrompt: `${buildCodebaseInvestigatorPrompt(listCommand)}

## Report Contract
When you are finished, call the complete_task tool. The report argument must be a valid JSON object containing your findings.

**Example of the final report**
\`\`\`json
{
  "SummaryOfFindings": "The core issue is a race condition in the \`updateUser\` function. The function reads the user's state, performs an asynchronous operation, and then writes the state back. If another request modifies the user state during the async operation, that change will be overwritten. The fix requires implementing a transactional read-modify-write pattern, potentially using a database lock or a versioning system.",
  "ExplorationTrace": [
    "Used \`grep\` to search for \`updateUser\` to locate the primary function.",
    "Read the file \`src/controllers/userController.js\` to understand the function's logic.",
    "Used ${listCommand} to look for related files, such as services or database models.",
    "Read \`src/services/userService.js\` and \`src/models/User.js\` to understand the data flow and how state is managed."
  ],
  "RelevantLocations": [
    {
      "FilePath": "src/controllers/userController.js",
      "Reasoning": "This file contains the \`updateUser\` function which has the race condition. It's the entry point for the problematic logic.",
      "KeySymbols": ["updateUser", "getUser", "saveUser"]
    },
    {
      "FilePath": "src/services/userService.js",
      "Reasoning": "This service is called by the controller and handles the direct interaction with the data layer. Any locking mechanism would likely be implemented here.",
      "KeySymbols": ["updateUserData"]
    }
  ]
}
\`\`\`
`,
    },
  };
};
