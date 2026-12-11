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
  formatOpenRouterMoney,
  formatOpenRouterResetCountdown,
  formatOpenRouterServerReset,
  getNextOpenRouterUtcReset,
  hasOpenRouterKeyUsage,
  isOfficialOpenRouterBaseUrl,
  OPENROUTER_FREE_REQUESTS_PER_MINUTE,
  OPENROUTER_QUOTA_REFRESH_INTERVAL_MS,
  parseOpenRouterCurrentKey,
  type OpenRouterDailyQuota,
  type OpenRouterKeyUsage,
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
  keyUsage?: OpenRouterKeyUsage;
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

function formatKeySpendLine(keyUsage: OpenRouterKeyUsage): string | undefined {
  const parts: string[] = [];
  if (keyUsage.usage !== undefined) {
    parts.push(`spend ${formatOpenRouterMoney(keyUsage.usage)}`);
  } else if (
    keyUsage.limit !== undefined ||
    keyUsage.limitRemaining !== undefined
  ) {
    parts.push('spend unavailable');
  }
  if (keyUsage.limit === null) {
    parts.push('no spending limit set');
  } else if (keyUsage.limit !== undefined) {
    parts.push(`of ${formatOpenRouterMoney(keyUsage.limit)}`);
  } else if (keyUsage.usage !== undefined) {
    parts.push('limit unavailable');
  }
  if (keyUsage.limitRemaining === null) {
    // Null remaining accompanies a null (unconfigured) limit, already
    // reported as "no spending limit set" above.
  } else if (keyUsage.limitRemaining !== undefined) {
    parts.push(`${formatOpenRouterMoney(keyUsage.limitRemaining)} left`);
  } else if (
    keyUsage.limit !== undefined &&
    keyUsage.limit !== null &&
    keyUsage.usage !== undefined
  ) {
    parts.push('remaining unavailable');
  }
  return parts.length > 0 ? `Key ${parts.join(' · ')}` : undefined;
}

function formatKeyPeriodsLine(
  keyUsage: OpenRouterKeyUsage,
): string | undefined {
  const parts: string[] = [];
  if (keyUsage.usageDaily !== undefined)
    parts.push(`daily ${formatOpenRouterMoney(keyUsage.usageDaily)}`);
  if (keyUsage.usageWeekly !== undefined)
    parts.push(`weekly ${formatOpenRouterMoney(keyUsage.usageWeekly)}`);
  if (keyUsage.usageMonthly !== undefined)
    parts.push(`monthly ${formatOpenRouterMoney(keyUsage.usageMonthly)}`);
  if (keyUsage.byokUsage !== undefined)
    parts.push(`BYOK ${formatOpenRouterMoney(keyUsage.byokUsage)}`);
  if (keyUsage.byokUsageDaily !== undefined)
    parts.push(`BYOK daily ${formatOpenRouterMoney(keyUsage.byokUsageDaily)}`);
  if (keyUsage.byokUsageWeekly !== undefined)
    parts.push(
      `BYOK weekly ${formatOpenRouterMoney(keyUsage.byokUsageWeekly)}`,
    );
  if (keyUsage.byokUsageMonthly !== undefined)
    parts.push(
      `BYOK monthly ${formatOpenRouterMoney(keyUsage.byokUsageMonthly)}`,
    );
  return parts.length > 0 ? `Usage ${parts.join(' · ')}` : undefined;
}

function formatKeyExpiryLine(keyUsage: OpenRouterKeyUsage): string | undefined {
  const parts: string[] = [];
  if (keyUsage.limitReset) {
    parts.push(
      `spend limit resets ${
        formatOpenRouterServerReset(keyUsage.limitReset) ?? keyUsage.limitReset
      }`,
    );
  }
  if (keyUsage.expiresAt) {
    const parsed = Date.parse(keyUsage.expiresAt);
    const display = Number.isFinite(parsed)
      ? new Date(parsed).toISOString().slice(0, 10)
      : keyUsage.expiresAt;
    parts.push(`key expires ${display}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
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
  // Monotonic sequence for server 429 events, so a successful refresh can
  // clear only the 429 it has actually reconciled (not a newer one that
  // arrived while that refresh was in flight).
  const rateLimitSeqRef = React.useRef(0);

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
    // A 429 recorded for a previous key/endpoint must not carry over.
    setServerRateLimit(undefined);
    if (!isOfficialOpenRouterBaseUrl(configuredBaseUrl)) {
      setSnapshot({ stale: false, status: 'custom-endpoint' });
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let controller: AbortController | undefined;
    let resolvedKey = credential;
    let inFlight = false;
    let pendingRefresh = false;

    const refresh = async (): Promise<void> => {
      if (cancelled || !resolvedKey) return;
      if (inFlight) {
        // Coalesce instead of dropping: a refresh requested while another
        // is in flight (e.g. by a 429 event) runs once the current one
        // settles, so the event is reconciled rather than lost.
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      const rateLimitSeqAtStart = rateLimitSeqRef.current;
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
        const parsed = parseOpenRouterCurrentKey(payload);
        if (
          !parsed ||
          (!parsed.dailyQuota && !hasOpenRouterKeyUsage(parsed.keyUsage))
        ) {
          throw new Error('OpenRouter returned an invalid quota response');
        }
        if (!cancelled) {
          // Confirmed success reconciles any 429 recorded before this
          // refresh started. A 429 that arrived during the flight has a
          // higher sequence and stays visible (the queued refresh below
          // reconciles it next).
          if (rateLimitSeqRef.current === rateLimitSeqAtStart) {
            setServerRateLimit(undefined);
          }
          setSnapshot({
            quota: parsed.dailyQuota,
            keyUsage: parsed.keyUsage,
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
        if (pendingRefresh && !cancelled) {
          pendingRefresh = false;
          void refresh();
        }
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
      rateLimitSeqRef.current += 1;
      setServerRateLimit(details);
      refreshRef.current?.();
    };
    coreEvents.on(CoreEvent.OpenRouterRateLimit, handleRateLimit);
    return () => {
      coreEvents.off(CoreEvent.OpenRouterRateLimit, handleRateLimit);
    };
  }, []);

  const quota = snapshot.quota;
  const keyUsage = snapshot.keyUsage;
  const hasKeyUsage = keyUsage ? hasOpenRouterKeyUsage(keyUsage) : false;
  const serverSummary = serverRateLimit
    ? 'server 429: ' +
      (serverRateLimit.remaining ?? '?') +
      ' / ' +
      (serverRateLimit.limit ?? '?')
    : undefined;
  const staleMarker = snapshot.stale ? 'stale' : undefined;
  const observedSummary =
    `M31A observed RPM ${observedRequests}/` +
    `${OPENROUTER_FREE_REQUESTS_PER_MINUTE}`;
  // Status that must survive every layout: server 429, stale marker, and
  // the process-local observed RPM.
  const compactStatusLine = [serverSummary, staleMarker, observedSummary]
    .filter(Boolean)
    .join(' · ');
  const withStatusLine = (primary: React.ReactNode): React.ReactNode => (
    <Box flexDirection="column">
      {primary}
      {(serverSummary || staleMarker) && (
        <Text color={theme.text.secondary} wrap="truncate-end">
          {[serverSummary, staleMarker].filter(Boolean).join(' · ')}
        </Text>
      )}
    </Box>
  );

  if (snapshot.status === 'custom-endpoint') {
    return withStatusLine(
      <Text color={theme.text.secondary}>
        quota unavailable for custom endpoint
      </Text>,
    );
  }
  if (snapshot.status === 'missing-key') {
    return withStatusLine(
      <Text color={theme.text.secondary}>no OpenRouter key</Text>,
    );
  }
  if (!quota && !hasKeyUsage) {
    return withStatusLine(
      <Text color={theme.text.secondary}>
        {snapshot.status === 'loading' ? 'loading quota…' : 'quota unavailable'}
      </Text>,
    );
  }

  const resetAt = getNextOpenRouterUtcReset(now);
  const resetCountdown = formatOpenRouterResetCountdown(resetAt, now);
  const usageColor = quota
    ? quota.remaining === 0
      ? theme.status.error
      : quota.used / quota.limit >= 0.8
        ? theme.status.warning
        : theme.text.primary
    : theme.text.secondary;
  const compactSummary = quota
    ? quota.used + '/' + quota.limit + ' · ' + quota.remaining + ' left'
    : undefined;
  const spendLine = keyUsage ? formatKeySpendLine(keyUsage) : undefined;
  const periodsLine = keyUsage ? formatKeyPeriodsLine(keyUsage) : undefined;
  const expiryLine = keyUsage ? formatKeyExpiryLine(keyUsage) : undefined;

  if (compact || width < 28) {
    return (
      <Box flexDirection="column">
        {quota ? (
          <Text color={usageColor} wrap="truncate-end">
            {compactSummary}
          </Text>
        ) : spendLine ? (
          <Text color={theme.text.secondary} wrap="truncate-end">
            {spendLine}
          </Text>
        ) : null}
        <Text color={theme.text.secondary} wrap="truncate-end">
          {compactStatusLine}
        </Text>
      </Box>
    );
  }

  if (width < 42) {
    return (
      <Box flexDirection="column">
        {quota ? (
          <Text color={usageColor} wrap="truncate-end">
            {compactSummary}
          </Text>
        ) : spendLine ? (
          <Text color={theme.text.secondary} wrap="truncate-end">
            {spendLine}
          </Text>
        ) : null}
        {quota && (
          <Text color={theme.text.secondary} wrap="truncate-end">
            Resets 00:00 UTC ({resetCountdown})
          </Text>
        )}
        {quota && spendLine && (
          <Text color={theme.text.secondary} wrap="truncate-end">
            {spendLine}
          </Text>
        )}
        <Text color={theme.text.secondary} wrap="truncate-end">
          {compactStatusLine}
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      {quota && (
        <Text color={usageColor}>
          {progressBar(quota)} free {quota.used}/{quota.limit} ·{' '}
          {quota.remaining} remaining
        </Text>
      )}
      {quota && (
        <Text color={theme.text.secondary}>
          {observedSummary} (policy) · resets 00:00 UTC ({resetCountdown})
        </Text>
      )}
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
      {spendLine && <Text color={theme.text.secondary}>{spendLine}</Text>}
      {periodsLine && <Text color={theme.text.secondary}>{periodsLine}</Text>}
      {expiryLine && <Text color={theme.text.secondary}>{expiryLine}</Text>}
    </Box>
  );
};
