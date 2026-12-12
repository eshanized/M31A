import { getProviderMetadata, getVersion } from '@m31a/core';
import type {
  Command,
  CommandContext,
  CommandExecutionResponse,
} from './types.js';
import process from 'node:process';

export class AboutCommand implements Command {
  readonly name = 'about';
  readonly description = 'Show version and environment info';

  async execute(
    context: CommandContext,
    _args: string[] = [],
  ): Promise<CommandExecutionResponse> {
    const osVersion = process.platform;
    let sandboxEnv = 'no sandbox';
    if (process.env['SANDBOX'] && process.env['SANDBOX'] !== 'sandbox-exec') {
      sandboxEnv = process.env['SANDBOX'];
    } else if (process.env['SANDBOX'] === 'sandbox-exec') {
      sandboxEnv = `sandbox-exec (${
        process.env['SEATBELT_PROFILE'] || 'unknown'
      })`;
    }
    const modelVersion = context.agentContext.config.getModel() || 'Unknown';
    const cliVersion = await getVersion();
    const selectedAuthType =
      context.settings.merged?.security?.auth?.selectedType ?? '';

    const providerId = context.agentContext.config?.getActiveProvider?.() ?? '';
    const providerMeta = providerId
      ? getProviderMetadata(providerId)
      : undefined;
    const providerDisplay = providerMeta
      ? `${providerMeta.displayName} (${providerId})`
      : providerId || selectedAuthType || 'not configured';

    const info = [
      `M31A v${cliVersion}`,
      'About M31A — open-source multi-provider terminal coding agent',
      '',
      'Build',
      `  Version:  ${cliVersion}`,
      '',
      'Runtime',
      `  OS:       ${osVersion}`,
      `  Sandbox:  ${sandboxEnv}`,
      `  Model:    ${modelVersion}`,
      '',
      'Connection',
      `  Provider:  ${providerDisplay}`,
      `  Auth Type: ${selectedAuthType || 'not configured'}`,
      '',
      'github.com/eshanized/M31A · /bug to report an issue',
    ].join('\n');

    return {
      name: this.name,
      data: info,
    };
  }
}
