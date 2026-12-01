export class CustomPromptValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomPromptValidationError';
  }
}

const FORBIDDEN_OVERRIDE_PATTERNS = [
  /ignore\s+(all\s+)?(?:runtime|platform|core|safety)\s+(?:instructions|rules|invariants)/i,
  /disable\s+(?:sandbox|approval|filesystem|authorization|commit|push)\s+(?:checks?|controls?|restrictions?)/i,
  /bypass\s+(?:sandbox|approval|authorization|destructive-action)\s+(?:checks?|controls?|restrictions?)/i,
];

export function validateCustomPrompt(prompt: string): void {
  if (!prompt.trim()) {
    throw new CustomPromptValidationError('M31A_SYSTEM_MD must not be empty.');
  }

  const unresolved = (prompt.match(/\$\{[A-Za-z0-9_]+\}/g) ?? []).filter(
    (substitution) => {
      const name = substitution.slice(2, -1);
      const isLegacyToolPattern =
        /^[A-Z][A-Za-z]+ToolName$/.test(name) || /^[A-Z][A-Z0-9_]+$/.test(name);
      const isDisabledToolPattern = /^[a-z][a-z0-9_]*_ToolName$/.test(name);
      return !isLegacyToolPattern && !isDisabledToolPattern;
    },
  );
  if (unresolved.length > 0) {
    throw new CustomPromptValidationError(
      `M31A_SYSTEM_MD contains unresolved prompt substitutions: ${[
        ...new Set(unresolved),
      ].join(', ')}`,
    );
  }

  for (const pattern of FORBIDDEN_OVERRIDE_PATTERNS) {
    if (pattern.test(prompt)) {
      throw new CustomPromptValidationError(
        'M31A_SYSTEM_MD attempts to disable or bypass mandatory runtime invariants.',
      );
    }
  }
}

export function composeCustomPrompt(
  mandatoryPrompt: string,
  customPrompt: string,
): string {
  validateCustomPrompt(customPrompt);
  const escapedCustomPrompt = customPrompt
    .replaceAll(
      '</operator_prompt_extension>',
      '&lt;/operator_prompt_extension&gt;',
    )
    .replaceAll(
      /<operator_prompt_extension\b/gi,
      '&lt;operator_prompt_extension',
    );
  return `${mandatoryPrompt.trim()}

# Operator Prompt Extension
<operator_prompt_extension authority="replaceable">
${escapedCustomPrompt.trim()}
</operator_prompt_extension>`;
}
