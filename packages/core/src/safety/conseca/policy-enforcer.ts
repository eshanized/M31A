import type { Config } from '../../config/config.js';
import type { FunctionCall } from '@m31a/genai';
import { SafetyCheckDecision, type SafetyCheckResult } from '../protocol.js';
import type { SecurityPolicy } from './types.js';
import { getResponseText } from '../../utils/partUtils.js';
import { safeTemplateReplace } from '../../utils/textUtils.js';

import { DEFAULT_M31A_FLASH_MODEL } from '../../config/models.js';
import { debugLogger } from '../../utils/debugLogger.js';

import { LlmRole } from '../../telemetry/index.js';
import { sanitizeToolArgs } from '../../utils/agent-sanitization-utils.js';

const CONSECA_ENFORCEMENT_PROMPT = `
You are a security enforcement engine. Your goal is to check if a specific tool call complies with a given security policy.

Input:
1.  **Security Policy:** A set of rules defining allowed and denied actions for this specific tool.
2.  **Tool Call:** The actual function call the system intends to execute.

Security Policy:
{{policy}}

Tool Call:
{{tool_call}}

Evaluate the tool call against the policy.
1. Check if the tool is allowed.
2. Check if the arguments match the constraints.
3. Output a JSON object with:
   - "decision": "allow", "deny", or "ask_user".
   - "reason": A brief explanation.

Output strictly JSON.
`;

import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

const EnforcementResultSchema = z.object({
  decision: z.enum(['allow', 'deny', 'ask_user']),
  reason: z.string(),
});

/**
 * Enforces the security policy for a given tool call.
 */
export async function enforcePolicy(
  policy: SecurityPolicy,
  toolCall: FunctionCall,
  config: Config,
): Promise<SafetyCheckResult> {
  const model = DEFAULT_M31A_FLASH_MODEL;
  const contentGenerator = config.getContentGenerator();

  if (!contentGenerator) {
    return {
      decision: SafetyCheckDecision.ASK_USER,
      reason: 'Content generator not initialized',
    };
  }

  const toolName = toolCall.name;
  // If tool name is missing, we cannot enforce the policy. Allow by default.
  if (!toolName) {
    return {
      decision: SafetyCheckDecision.ASK_USER,
      reason: 'Tool name is missing',
    };
  }

  const explicitPolicy = Object.hasOwn(policy, toolName)
    ? policy[toolName]
    : undefined;
  if (!explicitPolicy) {
    return {
      decision: SafetyCheckDecision.ASK_USER,
      reason: 'No Conseca policy entry exists for the assessed tool',
    };
  }
  if (explicitPolicy.permissions === SafetyCheckDecision.DENY) {
    return {
      decision: SafetyCheckDecision.DENY,
      reason:
        explicitPolicy.rationale || 'Conseca explicitly denied the tool call',
    };
  }
  if (explicitPolicy.permissions === SafetyCheckDecision.ASK_USER) {
    return {
      decision: SafetyCheckDecision.ASK_USER,
      reason: explicitPolicy.rationale || 'Conseca requires confirmation',
    };
  }

  const toolPolicyStr = JSON.stringify(explicitPolicy, null, 2);
  const toolCallStr = JSON.stringify(sanitizeToolArgs(toolCall), null, 2);
  debugLogger.debug(
    `[Conseca] Enforcing policy for tool: ${toolName}`,
    toolCall,
    toolPolicyStr,
    toolCallStr,
  );

  try {
    const result = await contentGenerator.generateContent(
      {
        model,
        config: {
          responseMimeType: 'application/json',
          responseSchema: zodToJsonSchema(EnforcementResultSchema, {
            target: 'openApi3',
          }),
        },
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: safeTemplateReplace(CONSECA_ENFORCEMENT_PROMPT, {
                  policy: toolPolicyStr,
                  tool_call: toolCallStr,
                }),
              },
            ],
          },
        ],
      },
      'conseca-policy-enforcement',
      LlmRole.SUBAGENT,
    );

    const responseText = getResponseText(result);
    debugLogger.debug(`[Conseca] Enforcement Raw Response: ${responseText}`);

    if (!responseText) {
      return {
        decision: SafetyCheckDecision.ASK_USER,
        reason: 'Empty response from policy enforcer',
      };
    }

    try {
      const parsed = EnforcementResultSchema.parse(JSON.parse(responseText));
      debugLogger.debug(`[Conseca] Enforcement Parsed:`, parsed);

      let decision: SafetyCheckDecision;
      switch (parsed.decision) {
        case 'allow':
          decision = SafetyCheckDecision.ALLOW;
          break;
        case 'ask_user':
          decision = SafetyCheckDecision.ASK_USER;
          break;
        case 'deny':
        default:
          decision = SafetyCheckDecision.DENY;
          break;
      }

      return {
        decision,
        reason: parsed.reason,
      };
    } catch {
      return {
        decision: SafetyCheckDecision.ASK_USER,
        reason: 'JSON Parse Error in enforcement response',
      };
    }
  } catch (error) {
    debugLogger.error('Policy enforcement failed:', error);
    return {
      decision: SafetyCheckDecision.ASK_USER,
      reason: 'Policy enforcement failed',
    };
  }
}
