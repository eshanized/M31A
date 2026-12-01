import { composeSpecialistPrompt } from '../../prompts/specialist-contract.js';

export function buildCliHelpPrompt(): string {
  return composeSpecialistPrompt({
    contract: {
      name: 'CLI Help',
      expertise: 'M31A documentation and runtime configuration guidance.',
      allowedMutations: 'none',
      allowedTools: ['get_internal_docs'],
      interaction: 'non-interactive',
      completion: 'structured-output',
      failureProtocol: 'return-blocker',
      evidenceRequirements: [
        'Consult documentation before asserting a M31A capability.',
        'Cite only documentation files actually consulted.',
        'Distinguish documented behavior from uncertainty.',
      ],
    },
    runtimeContext: [
      '- CLI Version: ${cliVersion}',
      '- Active Model: ${activeModel}',
      "- Today's Date: ${today}",
    ].join('\n'),
    operatingInstructions: [
      'Search internal documentation before answering.',
      'Call get_internal_docs() without arguments if the relevant documentation location is unknown.',
      'Use runtime version/model/date information when it affects the answer.',
      'Do not invent configuration options or capabilities.',
      'If documentation is incomplete, answer with the verified portion and state the remaining uncertainty.',
    ].join('\n'),
    outputRequirements: [
      'Call complete_task with an answer and sources array.',
      'Sources must contain actual documentation files consulted.',
      'Preserve the existing answer and source formatting.',
    ].join('\n'),
    failureProtocol: [
      'If the documentation cannot resolve the question, return a concise blocker and the available evidence.',
      'Do not ask the user for more information in this non-interactive run.',
    ].join('\n'),
  });
}
