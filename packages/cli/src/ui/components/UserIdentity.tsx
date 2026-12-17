import type React from 'react';
import { useMemo } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import {
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  type Config,
} from '@m31a/core';
import { hasActiveProviderKey } from './statusColumns.js';
import { getIconGlyph } from '../icons/index.js';

interface UserIdentityProps {
  config: Config;
}

export interface ProviderSummary {
  authType: AuthType;
  label: string;
  isWarning: boolean;
}

export function getProviderSummary(config: Config): ProviderSummary | null {
  const contentGenConfig = config.getContentGeneratorConfig();
  const authType = contentGenConfig?.authType;
  if (!authType) {
    return null;
  }

  const activeProvider =
    contentGenConfig?.provider ??
    (authType === AuthType.USE_NVIDIA_NIM
      ? (config.getActiveProvider?.() ?? NVIDIA_NIM_PROVIDER_ID)
      : undefined);
  const meta = activeProvider ? getProviderMetadata(activeProvider) : undefined;
  const isNim =
    authType === AuthType.USE_NVIDIA_NIM &&
    activeProvider === NVIDIA_NIM_PROVIDER_ID;
  if (isNim) {
    const hasKey = hasActiveProviderKey(config);
    const check = getIconGlyph('success');
    return {
      authType,
      label: `NVIDIA NIM (${hasKey ? `key ${check}` : 'no key'})`,
      isWarning: !hasKey,
    };
  }
  if (meta) {
    const hasKey = hasActiveProviderKey(config);
    const check = getIconGlyph('success');
    return {
      authType,
      label: `${meta.displayName} (${hasKey ? `key ${check}` : 'no key'})`,
      isWarning: meta.requiresApiKey && !hasKey,
    };
  }
  return {
    authType,
    label:
      activeProvider && activeProvider !== NVIDIA_NIM_PROVIDER_ID
        ? activeProvider
        : authType,
    isWarning: false,
  };
}

export const UserIdentity: React.FC<UserIdentityProps> = ({ config }) => {
  const summary = useMemo(() => getProviderSummary(config), [config]);

  if (!summary) {
    return null;
  }

  return (
    <Box flexDirection="column">
      <Box>
        <Text color={theme.text.secondary}>Provider: </Text>
        <Text
          color={
            summary.isWarning ? theme.status.warning : theme.status.success
          }
          wrap="truncate-end"
        >
          {summary.label}
        </Text>
      </Box>
    </Box>
  );
};
