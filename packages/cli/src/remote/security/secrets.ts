import { KeychainService, redactSecret } from '@m31a/core';

export const REMOTE_KEYCHAIN_SERVICE = 'm31a-remote';
export const TELEGRAM_BOT_TOKEN_ACCOUNT = 'telegram-bot-token';
export const GATEWAY_AUTH_SECRET_ACCOUNT = 'gateway-auth-secret';
export const RELAY_TUNNEL_SECRET_ACCOUNT = 'relay-tunnel-secret';

export interface RemoteSecretStore {
  getSecret(account: string): Promise<string | null>;
  setSecret(account: string, value: string): Promise<void>;
  deleteSecret(account: string): Promise<boolean>;
  isUsingFileFallback?(): Promise<boolean>;
}

/**
 * Keychain-backed secret store reusing M31A's KeychainService (OS keychain with
 * AES-256-GCM FileKeychain fallback on headless systems).
 */
export class KeychainRemoteSecretStore implements RemoteSecretStore {
  private readonly keychain: KeychainService;

  constructor(serviceName = REMOTE_KEYCHAIN_SERVICE) {
    this.keychain = new KeychainService(serviceName);
  }

  async getSecret(account: string): Promise<string | null> {
    return this.keychain.getPassword(account);
  }

  async setSecret(account: string, value: string): Promise<void> {
    await this.keychain.setPassword(account, value);
  }

  async deleteSecret(account: string): Promise<boolean> {
    return this.keychain.deletePassword(account);
  }

  async isUsingFileFallback(): Promise<boolean> {
    return this.keychain.isUsingFileFallback();
  }
}

/**
 * In-memory secret store intended for deterministic unit and integration tests.
 */
export class MemoryRemoteSecretStore implements RemoteSecretStore {
  private readonly store = new Map<string, string>();

  async getSecret(account: string): Promise<string | null> {
    return this.store.get(account) ?? null;
  }

  async setSecret(account: string, value: string): Promise<void> {
    this.store.set(account, value);
  }

  async deleteSecret(account: string): Promise<boolean> {
    return this.store.delete(account);
  }
}

/**
 * Validates Telegram Bot API token format (numeric bot id + ':' + secret part)
 * without logging or revealing the token.
 */
export function isValidTelegramBotTokenFormat(token: string): boolean {
  return /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token.trim());
}

/**
 * Redacts known remote secrets, bearer tokens, Telegram bot tokens, and API
 * key patterns from arbitrary log or error text.
 */
export function redactRemoteSecrets(
  text: string,
  extraSecrets: ReadonlyArray<string | undefined> = [],
): string {
  let sanitized = redactSecret(text);
  for (const secret of extraSecrets) {
    if (secret) {
      sanitized = redactSecret(sanitized, secret);
    }
  }
  // Redact Telegram Bot API URLs, bot tokens, Bearer tokens, and API keys
  sanitized = sanitized
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/\/bot\d{5,}:[A-Za-z0-9_-]{10,}/g, '/bot[REDACTED]')
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_BOT_TOKEN]')
    .replace(/\bnvapi-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bgsk_[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]');
  return sanitized;
}
