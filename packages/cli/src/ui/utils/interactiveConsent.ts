import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import chalk from 'chalk';
import { debugLogger, type SkillDefinition } from '@m31a/core';
import type { ConfirmationRequest } from '../types.js';
import { getIconGlyph } from '../icons/registry.js';

export const SKILLS_WARNING_MESSAGE = chalk.yellow(
  "Agent skills inject specialized instructions and domain-specific knowledge into the agent's system prompt. This can change how the agent interprets your requests and interacts with your environment. Review the skill definitions at the location(s) provided below to ensure they meet your security standards.",
);

/**
 * Builds a consent string for installing agent skills.
 */
export async function skillsConsentString(
  skills: SkillDefinition[],
  source: string,
  targetDir?: string,
  isLink = false,
): Promise<string> {
  const action = isLink ? 'Linking' : 'Installing';
  const output: string[] = [];
  output.push(`${action} agent skill(s) from "${source}".`);
  output.push(...(await renderSkillsList(skills)));

  if (targetDir) {
    const destLabel = isLink ? 'Link' : 'Install';
    output.push(`${destLabel} Destination: ${targetDir}`);
  }
  output.push('\n' + SKILLS_WARNING_MESSAGE);

  return output.join('\n');
}

async function renderSkillsList(skills: SkillDefinition[]): Promise<string[]> {
  const output: string[] = [];
  for (const skill of skills) {
    output.push(`  * ${chalk.bold(skill.name)}: ${skill.description}`);
    const skillDir = path.dirname(skill.location);
    let fileCountStr = '';
    try {
      const skillDirItems = await fs.readdir(skillDir);
      fileCountStr = ` (${skillDirItems.length} items in directory)`;
    } catch {
      fileCountStr = ` ${chalk.red(`${getIconGlyph('warning')} (Could not count items in directory)`)}`;
    }
    output.push(chalk.dim(`    (Source: ${skill.location})${fileCountStr}`));
    output.push('');
  }
  return output;
}

/**
 * Requests consent from the user to perform an action, in interactive mode.
 *
 * This should not be called from non-interactive mode as it will not work.
 *
 * @param consentDescription The description of the thing they will be consenting to.
 * @param addConfirmationRequest A function to actually add a prompt to the UI.
 * @param options.defaultToNo Selects "No" first in the dialog, so pressing
 *   Enter declines.
 * @returns boolean, whether they consented or not.
 */
export async function requestConsentInteractive(
  consentDescription: string,
  addConfirmationRequest: (value: ConfirmationRequest) => void,
  clearConfirmationRequest?: () => void,
  options: { defaultToNo?: boolean } = {},
): Promise<boolean> {
  return promptForConsentInteractive(
    consentDescription + '\n\nDo you want to continue?',
    addConfirmationRequest,
    clearConfirmationRequest,
    options.defaultToNo ?? false,
  );
}

async function promptForConsentInteractive(
  prompt: string,
  addConfirmationRequest: (value: ConfirmationRequest) => void,
  clearConfirmationRequest?: () => void,
  defaultToNo = false,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    addConfirmationRequest({
      prompt,
      ...(defaultToNo ? { defaultToNo } : {}),
      onConfirm: (resolvedConfirmed) => {
        clearConfirmationRequest?.();
        setImmediate(() => resolve(resolvedConfirmed));
      },
    });
  });
}

/**
 * Non-interactive prompts share stdin, so they run one at a time: each one
 * prints its description only after the previous one has its answer. The
 * queue is module-scoped on purpose: every caller reads the same process
 * stdin, so a queue per caller wouldn't keep their prompts apart. It only
 * holds the promise of the latest prompt.
 */
let nonInteractiveConsentQueue: Promise<unknown> = Promise.resolve();

/**
 * Requests consent from the user to perform an action, by reading a Y/n
 * character from stdin.
 *
 * This should not be called from interactive mode as it will break the CLI.
 *
 * @param consentDescription The description of the thing they will be consenting to.
 * @returns boolean, whether they consented or not.
 */
export async function requestConsentNonInteractive(
  consentDescription: string,
): Promise<boolean> {
  const ask = async () => {
    debugLogger.log(consentDescription);
    return promptForConsentNonInteractive(
      'Do you want to continue? [y/N]: ',
      false,
    );
  };
  const result = nonInteractiveConsentQueue.then(ask);
  nonInteractiveConsentQueue = result.catch(() => undefined);
  return result;
}

/**
 * Asks users a prompt and awaits for a y/n response on stdin.
 *
 * This should not be called from interactive mode as it will break the CLI.
 *
 * @param prompt A yes/no prompt to ask the user
 * @param defaultValue Whether to resolve as true or false on enter.
 * @returns Whether or not the user answers 'y' (yes).
 */
export async function promptForConsentNonInteractive(
  prompt: string,
  defaultValue = false,
): Promise<boolean> {
  const readline = await import('node:readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      rl.close();
      resolve(value);
    };

    rl.on?.('close', () => {
      finish(false);
    });

    rl.question(prompt, (answer) => {
      const trimmedAnswer = answer.trim().toLowerCase();
      if (trimmedAnswer === '') {
        finish(defaultValue);
      } else {
        finish(['y', 'yes'].includes(trimmedAnswer));
      }
    });
  });
}
