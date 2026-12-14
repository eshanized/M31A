import { Box, Newline, Text } from 'ink';
import {
  type Config,
  DEFAULT_PROVIDER_ID,
  getProviderMetadata,
} from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { useKeypress } from '../hooks/useKeypress.js';

interface PrivacyNoticeProps {
  onExit: () => void;
  config: Config;
}

const PrivacyNoticeText = ({
  onExit,
  config,
}: {
  onExit: () => void;
  config: Config;
}) => {
  useKeypress(
    (key) => {
      if (key.name === 'escape' || key.name === 'return') {
        onExit();
        return true;
      }
      return false;
    },
    { isActive: true },
  );

  const providerId =
    config?.getActiveProvider?.() ??
    config?.getProvider?.() ??
    DEFAULT_PROVIDER_ID;
  const meta = providerId ? getProviderMetadata(providerId) : undefined;
  const providerName = meta?.displayName ?? providerId ?? 'configured provider';
  const endpoint =
    config?.getProviderConfig?.()?.baseUrl ??
    (meta?.baseUrlEnvVar
      ? process.env[meta.baseUrlEnvVar]?.trim()
      : undefined) ??
    meta?.defaultBaseUrl ??
    'the configured endpoint';
  const credentialHint = meta?.apiKeyEnvVar
    ? `using your ${meta.apiKeyEnvVar}`
    : 'using your configured provider credentials';

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold color={theme.text.accent}>
        M31A Privacy Notice
      </Text>
      <Newline />
      <Text color={theme.text.primary}>
        M31A sends your prompts and tool inputs directly to the configured{' '}
        {providerName} endpoint ({endpoint}) {credentialHint}. Optional
        OpenTelemetry (OTLP) export is disabled unless configured.
      </Text>
      <Newline />
      <Text color={theme.text.secondary}>Press Esc to exit.</Text>
    </Box>
  );
};

export const PrivacyNotice = ({ onExit, config }: PrivacyNoticeProps) => (
  <Box borderStyle="round" padding={1} flexDirection="column">
    <PrivacyNoticeText onExit={onExit} config={config} />
  </Box>
);
