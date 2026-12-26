import { fetch } from 'sdk';
import { GATEWAY_SECRET, GATEWAY_URL, REQUEST_TIMEOUT_MS } from './config.js';

function isBlockedHostnameOrIp(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !h ||
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    ) {
      return true;
    }
  }
  if (
    h === '::1' ||
    h === '::' ||
    h.startsWith('fe80:') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('::ffff:') ||
    h.startsWith('::127.') ||
    h.startsWith('::7f') ||
    h.startsWith('64:ff9b:')
  ) {
    return true;
  }
  return false;
}

function isValidGatewayConfig(gatewayUrl, gatewaySecret) {
  if (
    typeof gatewayUrl !== 'string' ||
    gatewayUrl.includes('replace-with-your-gateway') ||
    typeof gatewaySecret !== 'string' ||
    gatewaySecret.length < 16 ||
    gatewaySecret.startsWith('REPLACE_WITH_')
  ) {
    return false;
  }
  try {
    const parsed = new URL(gatewayUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isBlockedHostnameOrIp(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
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
