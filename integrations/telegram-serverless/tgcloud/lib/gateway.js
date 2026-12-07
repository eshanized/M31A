import { fetch } from 'sdk';
import { GATEWAY_SECRET, GATEWAY_URL, REQUEST_TIMEOUT_MS } from './config.js';

function isValidGatewayConfig(gatewayUrl, gatewaySecret) {
  return (
    typeof gatewayUrl === 'string' &&
    gatewayUrl.startsWith('https://') &&
    !gatewayUrl.includes('replace-with-your-gateway') &&
    typeof gatewaySecret === 'string' &&
    gatewaySecret.length >= 16 &&
    !gatewaySecret.startsWith('REPLACE_WITH_')
  );
}

function normalizeBaseUrl(url) {
  return url.replace(/\/+$/, '');
}

async function fetchWithTimeout(url, options, timeoutMs) {
  if (typeof AbortController !== 'undefined') {
    const controller = new AbortController();
    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => controller.abort(), timeoutMs)
        : undefined;
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      if (timer !== undefined && typeof clearTimeout === 'function') {
        clearTimeout(timer);
      }
    }
  }
  return fetch(url, options);
}

/**
 * Sends an authenticated HTTPS request to the developer's local M31A Remote Gateway.
 */
export async function callGateway(method, path, options = {}) {
  const gatewayUrl = options.gatewayUrl ?? GATEWAY_URL;
  const gatewaySecret = options.gatewaySecret ?? GATEWAY_SECRET;
  if (!isValidGatewayConfig(gatewayUrl, gatewaySecret)) {
    return {
      ok: false,
      status: 500,
      error:
        'Telegram Serverless gateway configuration is incomplete. Copy config.example.js to config.js or pair with /pair <https://url> <secret> <code>.',
    };
  }

  const baseUrl = normalizeBaseUrl(gatewayUrl);
  const url = `${baseUrl}${path}`;
  const headers = {
    Authorization: `Bearer ${gatewaySecret}`,
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.idempotencyKey) {
    headers['X-Idempotency-Key'] = String(options.idempotencyKey);
  }

  try {
    const response = await fetchWithTimeout(
      url,
      {
        method,
        headers,
        ...(options.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
      },
      options.timeoutMs ?? REQUEST_TIMEOUT_MS ?? 12000,
    );

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const errorMsg =
        (data && typeof data.error === 'string' && data.error) ||
        (data && typeof data.message === 'string' && data.message) ||
        `Gateway returned HTTP ${response.status}.`;
      return {
        ok: false,
        status: response.status,
        error: errorMsg,
        data,
      };
    }

    return {
      ok: true,
      status: response.status,
      data,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 503,
      error: `M31A gateway is unreachable (${detail}). Ensure your workstation and "m31a remote start" + HTTPS tunnel are running.`,
    };
  }
}
