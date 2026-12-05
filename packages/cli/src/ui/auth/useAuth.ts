import { useState, useEffect, useCallback } from 'react';
import type { LoadedSettings } from '../../config/settings.js';
import {
  AuthType,
  type Config,
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  loadApiKey,
  loadProviderApiKey,
  debugLogger,
  ChangeAuthRequestedError,
} from '@m31a/core';
import { getErrorMessage } from '@m31a/core';
import { AuthState } from '../types.js';
import { validateAuthMethod } from '../../config/auth.js';

export async function validateAuthMethodWithSettings(
  authType: AuthType,
  settings: LoadedSettings,
): Promise<string | null> {
  const enforcedType = settings.merged.security.auth.enforcedType;
  if (enforcedType && enforcedType !== authType) {
    return `Authentication is enforced to be ${enforcedType}, but you are currently using ${authType}.`;
  }
  if (settings.merged.security.auth.useExternal) {
    return null;
  }
  if (authType === AuthType.USE_NVIDIA_NIM) {
    return null;
  }
  return validateAuthMethod(authType);
}

export const useAuthCommand = (
  settings: LoadedSettings,
  config: Config,
  initialAuthError: string | null = null,
) => {
  const [authState, setAuthState] = useState<AuthState>(
    initialAuthError
      ? AuthState.AwaitingApiKeyInput
      : AuthState.Unauthenticated,
  );

  const [authError, setAuthError] = useState<string | null>(initialAuthError);
  const [apiKeyDefaultValue, setApiKeyDefaultValue] = useState<
    string | undefined
  >(undefined);

  const onAuthError = useCallback(
    (error: string | null) => {
      setAuthError(error);
      if (error) {
        setAuthState(AuthState.AwaitingApiKeyInput);
      }
    },
    [setAuthError, setAuthState],
  );

  const reloadApiKey = useCallback(async () => {
    const activeProvider =
      config.getActiveProvider?.() ??
      config.getProvider?.() ??
      NVIDIA_NIM_PROVIDER_ID;

    // Registered OpenAI-compatible providers may carry their own key.
    const providerKey = config.getProviderConfig?.()?.apiKey;
    if (providerKey) {
      setApiKeyDefaultValue(providerKey);
      return providerKey;
    }

    const meta = getProviderMetadata(activeProvider);
    const envVar = meta?.apiKeyEnvVar ?? 'NVIDIA_API_KEY';
    const envKey = process.env[envVar];
    if (envKey !== undefined) {
      setApiKeyDefaultValue(envKey);
      return envKey;
    }

    const storedKey =
      (activeProvider === NVIDIA_NIM_PROVIDER_ID
        ? await loadApiKey()
        : await loadProviderApiKey(activeProvider)) ?? '';
    setApiKeyDefaultValue(storedKey);
    return storedKey;
  }, [config]);

  useEffect(() => {
    if (authState === AuthState.AwaitingApiKeyInput) {
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      reloadApiKey();
    }
  }, [authState, reloadApiKey]);

  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises
    (async () => {
      if (authState !== AuthState.Unauthenticated) {
        return;
      }

      const authType =
        settings.merged.security.auth.selectedType || AuthType.USE_NVIDIA_NIM;

      if (
        authType === AuthType.USE_NVIDIA_NIM &&
        !settings.merged.security.auth.useExternal
      ) {
        const key = await reloadApiKey();
        if (!key) {
          setAuthState(AuthState.AwaitingApiKeyInput);
          return;
        }
      }

      const error = await validateAuthMethodWithSettings(
        authType,
        settings,
      ).catch((e: unknown) => getErrorMessage(e));

      if (error) {
        onAuthError(error);
        return;
      }

      try {
        await config.refreshAuth(authType);

        debugLogger.log(`Authenticated via "${authType}".`);
        setAuthError(null);
        setAuthState(AuthState.Authenticated);
      } catch (e) {
        if (e instanceof ChangeAuthRequestedError) {
          setAuthError(null);
          setAuthState(AuthState.AwaitingApiKeyInput);
          return;
        }
        onAuthError(`Failed to sign in. Message: ${getErrorMessage(e)}`);
      }
    })();
  }, [
    settings,
    config,
    authState,
    setAuthState,
    setAuthError,
    onAuthError,
    reloadApiKey,
  ]);

  return {
    authState,
    setAuthState,
    authError,
    onAuthError,
    apiKeyDefaultValue,
    reloadApiKey,
  };
};
