import React from 'react';
import { Box, Text } from 'ink';
import {
  CoreEvent,
  coreEvents,
  loadProviderApiKey,
  OPENROUTER_DEFAULT_BASE_URL,
} from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { useConfig } from '../contexts/ConfigContext.js';
import {
  countRecentOpenRouterRequests,
  formatOpenRouterResetCountdown,
  formatOpenRouterServerReset,
  getNextOpenRouterUtcReset,
  isOfficialOpenRouterBaseUrl,
  OPENROUTER_FREE_REQUESTS_PER_MINUTE,
  OPENROUTER_QUOTA_REFRESH_INTERVAL_MS,
  parseOpenRouterDailyQuota,
  type OpenRouterDailyQuota,
  type OpenRouterServerRateLimit,
} from '../utils/openRouterQuota.js';

interface OpenRouterQuotaDisplayProps {
  apiKey?: string;
  baseUrl?: string;
  requestCount: number;
  width: number;
  compact?: boolean;
}

interface QuotaSnapshot {
  quota?: OpenRouterDailyQuota;
  updatedAt?: number;
  stale: boolean;
  status:
    | 'loading'
    | 'ready'
    | 'missing-key'
    | 'custom-endpoint'
    | 'unavailable';
}

const REFRESH_CLOCK_INTERVAL_MS = 15_000;
const MAX_CAPTURED_REQUEST_DELTA = 100;

function formatUpdatedAt(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function progressBar(quota: OpenRouterDailyQuota, width = 8): string {
  const filled = Math.max(
    0,
    Math.min(width, Math.round((quota.used / quota.limit) * width)),
  );
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

export const OpenRouterQuotaDisplay: React.FC<OpenRouterQuotaDisplayProps> = ({
  apiKey,
  baseUrl,
  requestCount,
  width,
  compact = false,
}) => {
  const config = useConfig();
  const providerConfig = config.getProviderConfig?.();
  const configuredBaseUrl =
    baseUrl?.trim() ||
    providerConfig?.baseUrl?.trim() ||
    process.env['OPENROUTER_BASE_URL']?.trim() ||
    OPENROUTER_DEFAULT_BASE_URL;
  const credential =
    apiKey?.trim() ||
    config.getContentGeneratorConfig?.()?.apiKey?.trim() ||
    providerConfig?.apiKey?.trim() ||
    process.env['OPENROUTER_API_KEY']?.trim() ||
    (config as { env?: Record<string, string | undefined> }).env?.[
      'OPENROUTER_API_KEY'
    ]?.trim();

  const [snapshot, setSnapshot] = React.useState<QuotaSnapshot>({
    stale: false,
    status: 'loading',
  });
  const [now, setNow] = React.useState(() => Date.now());
  const [observedRequests, setObservedRequests] = React.useState(0);
  const [serverRateLimit, setServerRateLimit] =
    React.useState<OpenRouterServerRateLimit>();
  const requestTimestamps = React.useRef<number[]>([]);
  const previousRequestCount = React.useRef(requestCount);
  const refreshRef = React.useRef<(() => void) | undefined>(undefined);

  React.useEffect(() => {
    const previous = previousRequestCount.current;
    if (requestCount < previous) {
      requestTimestamps.current = [];
    } else if (requestCount > previous) {
      const delta = Math.min(
        requestCount - previous,
        MAX_CAPTURED_REQUEST_DELTA,
      );
      const timestamp = Date.now();
      for (let i = 0; i < delta; i++) {
        requestTimestamps.current.push(timestamp);
      }
    }
    previousRequestCount.current = requestCount;
    requestTimestamps.current = requestTimestamps.current.filter(
      (timestamp) => timestamp > Date.now() - 60_000,
    );
    setObservedRequests(
      countRecentOpenRouterRequests(requestTimestamps.current),
    );
  }, [requestCount]);

  React.useEffect(() => {
    const interval = setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      requestTimestamps.current = requestTimestamps.current.filter(
        (timestamp) => timestamp > currentTime - 60_000,
      );
      setObservedRequests(
        countRecentOpenRouterRequests(requestTimestamps.current, currentTime),
      );
    }, REFRESH_CLOCK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  React.useEffect(() => {
    if (!isOfficialOpenRouterBaseUrl(configuredBaseUrl)) {
      setSnapshot({ stale: false, status: 'custom-endpoint' });
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let controller: AbortController | undefined;
    let resolvedKey = credential;
    let inFlight = false;

    const refresh = async () => {
      if (cancelled || !resolvedKey || inFlight) return;
      inFlight = true;
      controller = new AbortController();
      try {
        const response = await fetch(OPENROUTER_DEFAULT_BASE_URL + '/key', {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: 'Bearer ' + resolvedKey,
          },
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(
            'OpenRouter quota request failed (' + response.status + ')',
          );
        }
        const payload: unknown = await response.json();
        const quota = parseOpenRouterDailyQuota(payload);
        if (!quota) {
          throw new Error('OpenRouter returned an invalid quota response');
        }
        if (!cancelled) {
          setSnapshot({
            quota,
            updatedAt: Date.now(),
            stale: false,
            status: 'ready',
          });
        }
      } catch {
        if (!cancelled && !controller?.signal.aborted) {
          setSnapshot((previous) => ({
            ...previous,
            stale: true,
            status: previous.quota ? 'ready' : 'unavailable',
          }));
        }
      } finally {
        inFlight = false;
      }
    };

    const initialize = async () => {
      if (!resolvedKey) {
        try {
          resolvedKey = (await loadProviderApiKey('openrouter'))?.trim() || '';
        } catch {
          resolvedKey = '';
        }
      }
      if (cancelled) return;
      if (!resolvedKey) {
        setSnapshot({ stale: false, status: 'missing-key' });
        return;
      }
      await refresh();
      if (!cancelled) {
        timer = setInterval(
          () => void refresh(),
          OPENROUTER_QUOTA_REFRESH_INTERVAL_MS,
        );
      }
    };

    refreshRef.current = () => void refresh();
    void initialize();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      controller?.abort();
      refreshRef.current = undefined;
    };
  }, [configuredBaseUrl, credential]);

  React.useEffect(() => {
    const handleRateLimit = (details: OpenRouterServerRateLimit) => {
      setServerRateLimit(details);
      refreshRef.current?.();
    };
    coreEvents.on(CoreEvent.OpenRouterRateLimit, handleRateLimit);
    return () => {
      coreEvents.off(CoreEvent.OpenRouterRateLimit, handleRateLimit);
    };
  }, []);

  const quota = snapshot.quota;
  if (snapshot.status === 'custom-endpoint') {
    return (
      <Text color={theme.text.secondary}>
        quota unavailable for custom endpoint
      </Text>
    );
  }
  if (snapshot.status === 'missing-key') {
    return <Text color={theme.text.secondary}>no OpenRouter key</Text>;
  }
  if (!quota) {
    return (
      <Text color={theme.text.secondary}>
        {snapshot.status === 'loading' ? 'loading quota…' : 'quota unavailable'}
      </Text>
    );
  }

  const resetAt = getNextOpenRouterUtcReset(now);
  const resetCountdown = formatOpenRouterResetCountdown(resetAt, now);
  const usageRatio = quota.used / quota.limit;
  const usageColor =
    quota.remaining === 0
      ? theme.status.error
      : usageRatio >= 0.8
        ? theme.status.warning
        : theme.text.primary;
  const compactSummary =
    quota.used + '/' + quota.limit + ' · ' + quota.remaining + ' left';
  const serverSummary = serverRateLimit
    ? 'server 429: ' +
      (serverRateLimit.remaining ?? '?') +
      ' / ' +
      (serverRateLimit.limit ?? '?')
    : undefined;

  if (compact || width < 28) {
    return (
      <Text color={usageColor} wrap="truncate-end">
        {compactSummary}
      </Text>
    );
  }

  if (width < 42) {
    return (
      <Box flexDirection="column">
        <Text color={usageColor} wrap="truncate-end">
          {compactSummary}
        </Text>
        <Text color={theme.text.secondary} wrap="truncate-end">
          Resets 00:00 UTC ({resetCountdown})
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text color={usageColor}>
        {progressBar(quota)} {quota.used}/{quota.limit} · {quota.remaining}{' '}
        remaining
      </Text>
      <Text color={theme.text.secondary}>
        RPM {observedRequests}/{OPENROUTER_FREE_REQUESTS_PER_MINUTE} observed ·
        resets 00:00 UTC ({resetCountdown})
      </Text>
      <Text color={theme.text.secondary}>
        Updated{' '}
        {snapshot.updatedAt ? formatUpdatedAt(snapshot.updatedAt) : '--:--:--'}
        {snapshot.stale ? ' · stale' : ''}
        {serverSummary ? ' · ' + serverSummary : ''}
        {serverRateLimit?.reset
          ? ' · server reset ' +
            (formatOpenRouterServerReset(serverRateLimit.reset) ??
              serverRateLimit.reset)
          : ''}
        {serverRateLimit?.retryAfter
          ? ' · retry after ' + serverRateLimit.retryAfter
          : ''}
      </Text>
    </Box>
  );
};
