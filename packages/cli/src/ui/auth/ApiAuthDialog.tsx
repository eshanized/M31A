import type React from 'react';
import { useRef, useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { TextInput } from '../components/shared/TextInput.js';
import { useTextBuffer } from '../components/shared/text-buffer.js';
import { useUIState } from '../contexts/UIStateContext.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  clearApiKey,
  clearProviderApiKey,
  debugLogger,
  getApiKeyStorageType,
  getProviderMetadata,
  normalizeProviderId,
} from '@m31a/core';
import { useKeypress } from '../hooks/useKeypress.js';
import { Command } from '../key/keyMatchers.js';
import { useKeyMatchers } from '../hooks/useKeyMatchers.js';

interface ApiAuthDialogProps {
  onSubmit: (apiKey: string) => void;
  onCancel: () => void;
  error?: string | null;
  defaultValue?: string;
  providerId?: string;
}

export function ApiAuthDialog({
  onSubmit,
  onCancel,
  error,
  defaultValue = '',
  providerId = NVIDIA_NIM_PROVIDER_ID,
}: ApiAuthDialogProps): React.JSX.Element {
  const normalizedProviderId =
    normalizeProviderId(providerId) || NVIDIA_NIM_PROVIDER_ID;
  const providerMeta = getProviderMetadata(normalizedProviderId);
  const displayName = providerMeta?.displayName ?? normalizedProviderId;
  const envVarName = providerMeta?.apiKeyEnvVar;
  const docsUrl = providerMeta?.apiKeyDocsUrl;

  const keyMatchers = useKeyMatchers();
  const { mainAreaWidth, terminalWidth } = useUIState();
  const [isApiKeyVisible, setIsApiKeyVisible] = useState(false);
  const [storageType, setStorageType] = useState<
    'not_checked' | 'checking' | 'keychain' | 'encrypted_file' | 'unavailable'
  >('not_checked');
  const storageRequestId = useRef(0);
  const viewportWidth = Math.max(20, (mainAreaWidth || terminalWidth) - 8);

  const pendingPromise = useRef<{ cancel: () => void } | null>(null);

  useEffect(
    () => () => {
      pendingPromise.current?.cancel();
      storageRequestId.current += 1;
    },
    [],
  );

  const initialApiKey = defaultValue;

  const buffer = useTextBuffer({
    initialText: initialApiKey || '',
    initialCursorOffset: initialApiKey?.length || 0,
    viewport: {
      width: viewportWidth,
      height: 4,
    },
    inputFilter: (text) =>
      text.replace(/[^a-zA-Z0-9_.-]/g, '').replace(/[\r\n]/g, ''),
    singleLine: true,
  });

  const handleSubmit = (value: string) => {
    onSubmit(value);
  };

  const handleClear = () => {
    pendingPromise.current?.cancel();

    let isCancelled = false;
    const clearPromise =
      normalizedProviderId === NVIDIA_NIM_PROVIDER_ID
        ? clearApiKey()
        : clearProviderApiKey(normalizedProviderId);
    const wrappedPromise = new Promise<void>((resolve, reject) => {
      clearPromise.then(
        () => !isCancelled && resolve(),
        (err) => !isCancelled && reject(err),
      );
    });

    pendingPromise.current = {
      cancel: () => {
        isCancelled = true;
      },
    };

    return wrappedPromise
      .then(() => {
        buffer.setText('');
      })
      .catch((err) => {
        debugLogger.debug('Failed to clear API key:', err);
      });
  };

  useKeypress(
    (key) => {
      if (key.ctrl && key.name === 'i') {
        const requestId = ++storageRequestId.current;
        setStorageType('checking');
        void getApiKeyStorageType()
          .then((type) => {
            if (storageRequestId.current === requestId) setStorageType(type);
          })
          .catch(() => {
            if (storageRequestId.current === requestId) {
              setStorageType('unavailable');
            }
          });
        return true;
      }
      if (key.ctrl && key.name === 'r') {
        setIsApiKeyVisible((visible) => !visible);
        return true;
      }
      if (keyMatchers[Command.CLEAR_INPUT](key)) {
        void handleClear();
        return true;
      }
      return false;
    },
    { isActive: true },
  );

  return (
    <Box
      borderStyle="round"
      borderColor={theme.ui.focus}
      flexDirection="column"
      padding={1}
      width="100%"
    >
      <Text bold color={theme.text.primary}>
        Enter {displayName} API Key
      </Text>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.text.primary}>
          Enter your {displayName} API key
          {envVarName ? ` (${envVarName})` : ''}. The key is masked while you
          type.
        </Text>
        {providerMeta?.accountIdEnvVar && (
          <Text color={theme.text.secondary}>
            Also set {providerMeta.accountIdEnvVar} in your shell
            environment to your Cloudflare Account ID before starting M31A.
            This value is not stored as an API key.
          </Text>
        )}
        <Text color={theme.text.secondary}>
          Credential storage:{' '}
          {storageType === 'keychain'
            ? 'operating-system keychain'
            : storageType === 'encrypted_file'
              ? 'encrypted local file fallback'
              : storageType === 'checking'
                ? 'checking available secure storage…'
                : storageType === 'not_checked'
                  ? 'Press Ctrl+I to inspect'
                  : 'backend unavailable; storage will be checked when saving'}
        </Text>
        {docsUrl && (
          <Text color={theme.text.secondary}>
            You can get an API key from{' '}
            <Text color={theme.text.link}>{docsUrl}</Text>
          </Text>
        )}
      </Box>
      <Box marginTop={1} flexDirection="row">
        <Box
          borderStyle="round"
          borderColor={theme.border.default}
          paddingX={1}
          flexGrow={1}
        >
          <TextInput
            buffer={buffer}
            onSubmit={handleSubmit}
            onCancel={onCancel}
            placeholder="Paste your API key here"
            mask={!isApiKeyVisible}
          />
        </Box>
      </Box>
      {error && (
        <Box marginTop={1}>
          <Text color={theme.status.error}>{error}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text color={theme.text.secondary}>
          (Enter submit · Esc cancel · Ctrl+I inspect storage · Ctrl+R
          reveal/hide · Ctrl+C clear stored key)
        </Text>
      </Box>
    </Box>
  );
}
