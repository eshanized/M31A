import {
  debugLogger,
  OutputFormat,
  ExitCodes,
  getAuthTypeFromEnv,
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  isBuiltInProviderId,
  type Config,
} from '@m31a/core';
import { type LoadedSettings } from './config/settings.js';
import { validateAuthMethod, validateProviderAuth } from './config/auth.js';
import { handleError } from './utils/errors.js';
import { runExitCleanup } from './utils/cleanup.js';

export async function validateNonInteractiveAuth(
  configuredAuthType: AuthType | undefined,
  useExternalAuth: boolean | undefined,
  nonInteractiveConfig: Config,
  settings: LoadedSettings,
) {
  try {
    const effectiveAuthType =
      configuredAuthType || getAuthTypeFromEnv() || AuthType.USE_NVIDIA_NIM;

    const enforcedType = settings.merged.security.auth.enforcedType;
    if (enforcedType && effectiveAuthType !== enforcedType) {
      throw new Error(
        `The enforced authentication type is '${enforcedType}', but the current type is '${effectiveAuthType}'. Please re-authenticate with the correct type.`,
      );
    }

    const authType: AuthType = effectiveAuthType;

    const providerId = nonInteractiveConfig.getProvider?.();
    const isBuiltInNonNim = Boolean(
      providerId &&
        providerId.toLowerCase() !== NVIDIA_NIM_PROVIDER_ID &&
        isBuiltInProviderId(providerId),
    );
    const hasCustomProvider =
      Boolean(
        providerId &&
          providerId.toLowerCase() !== NVIDIA_NIM_PROVIDER_ID &&
          !isBuiltInNonNim,
      ) ||
      Boolean(nonInteractiveConfig.getProviderConfig?.() && !isBuiltInNonNim) ||
      Boolean(process.env['M31A_PROVIDER_BASE_URL']);

    if (!useExternalAuth && !hasCustomProvider) {
      const err =
        isBuiltInNonNim && providerId
          ? await validateProviderAuth(
              providerId,
              nonInteractiveConfig.getProviderConfig?.()?.apiKey,
            )
          : await validateAuthMethod(String(authType));
      if (err != null) {
        throw new Error(err);
      }
    }

    return authType;
  } catch (error) {
    const outputFormat = nonInteractiveConfig.getOutputFormat();
    if (
      outputFormat === OutputFormat.JSON ||
      outputFormat === OutputFormat.STREAM_JSON
    ) {
      handleError(
        error instanceof Error ? error : new Error(String(error)),
        nonInteractiveConfig,
        ExitCodes.FATAL_AUTHENTICATION_ERROR,
      );
    } else {
      debugLogger.error(error instanceof Error ? error.message : String(error));
      await runExitCleanup();
      process.exit(ExitCodes.FATAL_AUTHENTICATION_ERROR);
    }
  }
}
