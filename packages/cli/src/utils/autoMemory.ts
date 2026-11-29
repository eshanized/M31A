import { debugLogger, startMemoryService, type Config } from '@m31a/core';

export function startAutoMemoryIfEnabled(config: Config): void {
  if (!config.isAutoMemoryEnabled()) {
    return;
  }

  startMemoryService(config).catch((e) => {
    debugLogger.error('Failed to start memory service:', e);
  });
}
