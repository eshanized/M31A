import type React from 'react';
import { useContext } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { GIT_COMMIT_INFO } from '../../generated/git-commit.js';
import { ConfigContext } from '../contexts/ConfigContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  getDisplayString,
  getProviderMetadata,
} from '@m31a/core';

interface AboutBoxProps {
  cliVersion: string;
  osVersion: string;
  sandboxEnv: string;
  modelVersion: string;
  selectedAuthType: string;
}

export const AboutBox: React.FC<AboutBoxProps> = ({
  cliVersion,
  osVersion,
  sandboxEnv,
  modelVersion,
  selectedAuthType,
}) => {
  const settings = useSettings();
  const config = useContext(ConfigContext);
  const showUserIdentity = settings.merged.ui.showUserIdentity;

  const activeProviderId = config?.getActiveProvider?.();
  const effectiveProviderId =
    activeProviderId &&
    (activeProviderId !== NVIDIA_NIM_PROVIDER_ID ||
      selectedAuthType === NVIDIA_NIM_PROVIDER_ID)
      ? activeProviderId
      : selectedAuthType;
  const providerMeta = getProviderMetadata(effectiveProviderId);
  const providerDisplay = providerMeta
    ? `${providerMeta.displayName} (${effectiveProviderId})`
    : effectiveProviderId;

  const providerConfig = config?.getProviders?.()?.[effectiveProviderId];
  const endpointDisplay =
    providerConfig?.baseUrl ??
    (effectiveProviderId === 'groq'
      ? process.env['GROQ_BASE_URL']
      : effectiveProviderId === 'openrouter'
        ? process.env['OPENROUTER_BASE_URL']
        : effectiveProviderId === 'tokenrouter'
          ? process.env['TOKENROUTER_BASE_URL']
          : effectiveProviderId === 'nvidia-nim'
            ? process.env['NVIDIA_NIM_BASE_URL']
            : undefined) ??
    providerMeta?.defaultBaseUrl ??
    process.env['NVIDIA_NIM_BASE_URL'] ??
    'https://integrate.api.nvidia.com/v1';

  return (
    <Box
      borderStyle="round"
      borderColor={theme.border.default}
      flexDirection="column"
      padding={1}
      marginY={1}
      width="100%"
    >
      <Box marginBottom={1}>
        <Text bold color={theme.text.accent}>
          About M31A
        </Text>
      </Box>
      <Box flexDirection="row">
        <Box width="35%">
          <Text bold color={theme.text.link}>
            CLI Version
          </Text>
        </Box>
        <Box>
          <Text color={theme.text.primary}>{cliVersion}</Text>
        </Box>
      </Box>
      {GIT_COMMIT_INFO && !['N/A'].includes(GIT_COMMIT_INFO) && (
        <Box flexDirection="row">
          <Box width="35%">
            <Text bold color={theme.text.link}>
              Git Commit
            </Text>
          </Box>
          <Box>
            <Text color={theme.text.primary}>{GIT_COMMIT_INFO}</Text>
          </Box>
        </Box>
      )}
      <Box flexDirection="row">
        <Box width="35%">
          <Text bold color={theme.text.link}>
            Model
          </Text>
        </Box>
        <Box>
          <Text color={theme.text.primary}>
            {getDisplayString(modelVersion)}
          </Text>
        </Box>
      </Box>
      <Box flexDirection="row">
        <Box width="35%">
          <Text bold color={theme.text.link}>
            Sandbox
          </Text>
        </Box>
        <Box>
          <Text color={theme.text.primary}>{sandboxEnv}</Text>
        </Box>
      </Box>
      <Box flexDirection="row">
        <Box width="35%">
          <Text bold color={theme.text.link}>
            OS
          </Text>
        </Box>
        <Box>
          <Text color={theme.text.primary}>{osVersion}</Text>
        </Box>
      </Box>
      {showUserIdentity && (
        <Box flexDirection="row">
          <Box width="35%">
            <Text bold color={theme.text.link}>
              Provider
            </Text>
          </Box>
          <Box>
            <Text color={theme.text.primary}>{providerDisplay}</Text>
          </Box>
        </Box>
      )}
      {showUserIdentity && (
        <Box flexDirection="row">
          <Box width="35%">
            <Text bold color={theme.text.link}>
              Endpoint
            </Text>
          </Box>
          <Box>
            <Text color={theme.text.primary}>{endpointDisplay}</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
};
