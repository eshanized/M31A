import type React from 'react';
import { useContext, useMemo } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { GIT_COMMIT_INFO } from '../../generated/git-commit.js';
import { ConfigContext } from '../contexts/ConfigContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { ThemedGradient } from './ThemedGradient.js';
import { getMascotIcon, longAsciiLogoCompactText } from './AsciiArt.js';
import { getAsciiArtWidth } from '../utils/textUtils.js';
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

const LABEL_WIDTH = 14;

interface AboutRowProps {
  label: string;
  value: string;
  secondary?: boolean;
}

/** A single aligned label/value pair inside the card. */
const AboutRow: React.FC<AboutRowProps> = ({ label, value, secondary }) => (
  <Box flexDirection="row">
    <Box width={LABEL_WIDTH} flexShrink={0}>
      <Text color={theme.text.secondary}>{label}</Text>
    </Box>
    <Box flexShrink={1}>
      <Text
        color={secondary ? theme.text.secondary : theme.text.primary}
        wrap="truncate-end"
      >
        {value}
      </Text>
    </Box>
  </Box>
);

interface AboutSectionProps {
  title: string;
  children: React.ReactNode;
}

/** Groups related facts so the card scans as Build / Runtime / Connection. */
const AboutSection: React.FC<AboutSectionProps> = ({ title, children }) => (
  <Box flexDirection="column" marginTop={1}>
    <Text bold color={theme.text.link}>
      {title}
    </Text>
    <Box flexDirection="column" paddingLeft={1}>
      {children}
    </Box>
  </Box>
);

export const AboutBox: React.FC<AboutBoxProps> = ({
  cliVersion,
  osVersion,
  sandboxEnv,
  modelVersion,
  selectedAuthType,
}) => {
  const settings = useSettings();
  const config = useContext(ConfigContext);
  const uiState = useUIState();
  const showUserIdentity = settings.merged.ui.showUserIdentity;

  const contentWidth = uiState.mainAreaWidth || uiState.terminalWidth || 80;
  const wordmark = useMemo(() => {
    const art = longAsciiLogoCompactText.trim();
    // Leave room for the card border/padding so the art never crowds values.
    return contentWidth >= getAsciiArtWidth(art) + 24 ? art : '';
  }, [contentWidth]);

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

  const hasGitCommit =
    Boolean(GIT_COMMIT_INFO) && !['N/A'].includes(GIT_COMMIT_INFO);

  return (
    <Box
      borderStyle="round"
      borderColor={theme.border.default}
      flexDirection="column"
      paddingX={2}
      paddingY={1}
      marginY={1}
      width="100%"
    >
      {/* Hero: the canonical M31A wordmark, with a compact fallback. */}
      <Box flexDirection="column" alignItems="center" marginBottom={1}>
        <ThemedGradient>
          <Text>{wordmark || getMascotIcon()}</Text>
        </ThemedGradient>
        <Box marginTop={1}>
          <Text bold color={theme.text.accent}>
            ◈ M31A v{cliVersion}
          </Text>
        </Box>
        <Text color={theme.text.secondary} wrap="truncate-end">
          About M31A — open-source terminal coding agent powered by NVIDIA NIM
        </Text>
      </Box>

      <Box
        borderBottom
        borderTop={false}
        borderLeft={false}
        borderRight={false}
        borderStyle="single"
        borderColor={theme.border.default}
      />

      <AboutSection title="Build">
        <AboutRow label="CLI Version" value={cliVersion} />
        {hasGitCommit && (
          <AboutRow label="Git Commit" value={GIT_COMMIT_INFO} secondary />
        )}
      </AboutSection>

      <AboutSection title="Runtime">
        <AboutRow label="Model" value={getDisplayString(modelVersion)} />
        <AboutRow label="Sandbox" value={sandboxEnv} />
        <AboutRow label="OS" value={osVersion} />
      </AboutSection>

      {showUserIdentity && (
        <AboutSection title="Connection">
          <AboutRow label="Provider" value={providerDisplay} />
          <AboutRow label="Endpoint" value={endpointDisplay} secondary />
        </AboutSection>
      )}

      <Box marginTop={1}>
        <Text color={theme.ui.comment} wrap="truncate-end">
          github.com/eshanized/M31A · /bug to report an issue
        </Text>
      </Box>
    </Box>
  );
};
