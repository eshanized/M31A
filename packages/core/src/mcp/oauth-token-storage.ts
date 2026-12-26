import { coreEvents } from '../utils/events.js';
import * as crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { Storage } from '../config/storage.js';
import { getErrorMessage } from '../utils/errors.js';
import type {
  OAuthToken,
  OAuthCredentials,
  TokenStorage,
} from './token-storage/types.js';
import { HybridTokenStorage } from './token-storage/hybrid-token-storage.js';
import {
  DEFAULT_SERVICE_NAME,
  FORCE_ENCRYPTED_FILE_ENV_VAR,
} from './token-storage/index.js';

/**
 * Class for managing OAuth token storage and retrieval.
 * Used by both MCP and A2A OAuth providers. Pass a custom `tokenFilePath`
 * to store tokens in a protocol-specific file.
 */
export class MCPOAuthTokenStorage implements TokenStorage {
  private readonly hybridTokenStorage: HybridTokenStorage;
  private readonly useEncryptedFile =
    process.env[FORCE_ENCRYPTED_FILE_ENV_VAR] === 'true';
  private readonly customTokenFilePath?: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    tokenFilePath?: string,
    serviceName: string = DEFAULT_SERVICE_NAME,
  ) {
    this.customTokenFilePath = tokenFilePath;
    this.hybridTokenStorage = new HybridTokenStorage(serviceName);
  }

  /**
   * Get the path to the token storage file.
   *
   * @returns The full path to the token storage file
   */
  private getTokenFilePath(): string {
    return this.customTokenFilePath ?? Storage.getMcpOAuthTokensPath();
  }

  /**
   * Ensure the config directory exists with owner-only permissions.
   */
  private async ensureConfigDir(): Promise<void> {
    const configDir = path.dirname(this.getTokenFilePath());
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async writeTokensAtomic(
    tokenFile: string,
    tokenArray: OAuthCredentials[],
  ): Promise<void> {
    await this.ensureConfigDir();
    const tmpPath = `${tokenFile}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    await fs.writeFile(tmpPath, JSON.stringify(tokenArray, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    try {
      if (typeof fs.chmod === 'function') {
        try {
          await fs.chmod(tmpPath, 0o600);
        } catch {
          // Best-effort permission tightening
        }
      }
      await fs.rename(tmpPath, tokenFile);
    } catch (error) {
      try {
        await fs.unlink(tmpPath);
      } catch {
        // Best-effort temp cleanup
      }
      throw error;
    }
    if (typeof fs.chmod === 'function') {
      try {
        await fs.chmod(tokenFile, 0o600);
      } catch {
        // Best-effort permission tightening
      }
    }
  }

  /**
   * Load all stored MCP OAuth tokens.
   *
   * @returns A map of server names to credentials
   */
  async getAllCredentials(): Promise<Map<string, OAuthCredentials>> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.getAllCredentials();
    }
    const tokenMap = new Map<string, OAuthCredentials>();

    try {
      const tokenFile = this.getTokenFilePath();
      const data = await fs.readFile(tokenFile, 'utf-8');
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const tokens = JSON.parse(data) as OAuthCredentials[];

      for (const credential of tokens) {
        tokenMap.set(credential.serverName, credential);
      }
    } catch (error) {
      // File doesn't exist or is invalid, return empty map
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        coreEvents.emitFeedback(
          'error',
          `Failed to load MCP OAuth tokens: ${getErrorMessage(error)}`,
          error,
        );
      }
    }

    return tokenMap;
  }

  async listServers(): Promise<string[]> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.listServers();
    }
    const tokens = await this.getAllCredentials();
    return Array.from(tokens.keys());
  }

  async setCredentials(credentials: OAuthCredentials): Promise<void> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.setCredentials(credentials);
    }
    return this.runSerialized(async () => {
      const tokens = await this.getAllCredentials();
      tokens.set(credentials.serverName, credentials);

      const tokenArray = Array.from(tokens.values());
      const tokenFile = this.getTokenFilePath();

      try {
        await this.writeTokensAtomic(tokenFile, tokenArray);
      } catch (error) {
        coreEvents.emitFeedback(
          'error',
          `Failed to save MCP OAuth token: ${getErrorMessage(error)}`,
          error,
        );
        throw error;
      }
    });
  }

  /**
   * Save a token for a specific MCP server.
   *
   * @param serverName The name of the MCP server
   * @param token The OAuth token to save
   * @param clientId Optional client ID used for this token
   * @param tokenUrl Optional token URL used for this token
   * @param mcpServerUrl Optional MCP server URL
   */
  async saveToken(
    serverName: string,
    token: OAuthToken,
    clientId?: string,
    tokenUrl?: string,
    mcpServerUrl?: string,
  ): Promise<void> {
    await this.ensureConfigDir();

    const existing = await this.getCredentials(serverName);
    const mergedRefreshToken =
      token.refreshToken || existing?.token.refreshToken;

    const mergedToken = {
      ...token,
      refreshToken: mergedRefreshToken,
    };

    const credential: OAuthCredentials = {
      serverName,
      token: mergedToken,
      clientId,
      tokenUrl,
      mcpServerUrl,
      updatedAt: Date.now(),
    };

    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.setCredentials(credential);
    }
    await this.setCredentials(credential);
  }

  /**
   * Get a token for a specific MCP server.
   *
   * @param serverName The name of the MCP server
   * @returns The stored credentials or null if not found
   */
  async getCredentials(serverName: string): Promise<OAuthCredentials | null> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.getCredentials(serverName);
    }
    const tokens = await this.getAllCredentials();
    return tokens.get(serverName) || null;
  }

  /**
   * Remove a token for a specific MCP server.
   *
   * @param serverName The name of the MCP server
   */
  async deleteCredentials(serverName: string): Promise<void> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.deleteCredentials(serverName);
    }
    return this.runSerialized(async () => {
      const tokens = await this.getAllCredentials();

      if (tokens.delete(serverName)) {
        const tokenArray = Array.from(tokens.values());
        const tokenFile = this.getTokenFilePath();

        try {
          if (tokenArray.length === 0) {
            // Remove file if no tokens left
            await fs.unlink(tokenFile);
          } else {
            await this.writeTokensAtomic(tokenFile, tokenArray);
          }
        } catch (error) {
          coreEvents.emitFeedback(
            'error',
            `Failed to remove MCP OAuth token: ${getErrorMessage(error)}`,
            error,
          );
        }
      }
    });
  }

  /**
   * Check if a token is expired.
   *
   * @param token The token to check
   * @returns True if the token is expired
   */
  isTokenExpired(token: OAuthToken): boolean {
    if (!token.expiresAt) {
      return false; // No expiry, assume valid
    }

    // Add a 5-minute buffer to account for clock skew
    const bufferMs = 5 * 60 * 1000;
    return Date.now() + bufferMs >= token.expiresAt;
  }

  /**
   * Clear all stored MCP OAuth tokens.
   */
  async clearAll(): Promise<void> {
    if (this.useEncryptedFile) {
      return this.hybridTokenStorage.clearAll();
    }
    try {
      const tokenFile = this.getTokenFilePath();
      await fs.unlink(tokenFile);
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        coreEvents.emitFeedback(
          'error',
          `Failed to clear MCP OAuth tokens: ${getErrorMessage(error)}`,
          error,
        );
      }
    }
  }
}
