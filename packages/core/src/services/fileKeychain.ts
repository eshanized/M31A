import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import type { Keychain } from './keychainTypes.js';
import { M31A_DIR, homedir } from '../utils/paths.js';

const V2_PREFIX = 'v2:';

export class FileKeychain implements Keychain {
  private readonly tokenFilePath: string;
  private readonly legacyEncryptionKey: Buffer;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor() {
    const configDir = path.join(homedir(), M31A_DIR);
    this.tokenFilePath = path.join(configDir, 'm31a-credentials.json');
    this.legacyEncryptionKey = this.deriveLegacyEncryptionKey();
  }

  private getKeyFilePath(): string {
    return `${this.tokenFilePath}.key`;
  }

  private deriveLegacyEncryptionKey(): Buffer {
    const salt = `${os.hostname()}-${os.userInfo().username}-m31a`;
    return crypto.scryptSync('m31a-oauth', salt, 32);
  }

  private async getOrCreateEncryptionKey(): Promise<Buffer> {
    await this.ensureDirectoryExists();
    const keyPath = this.getKeyFilePath();
    try {
      const existing = await fs.readFile(keyPath, 'utf-8');
      const buf = Buffer.from(existing.trim(), 'hex');
      if (buf.length === 32) {
        return buf;
      }
      throw new Error(`Invalid keychain key length in ${keyPath}`);
    } catch (error: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        throw error;
      }
    }
    const newKey = crypto.randomBytes(32);
    const tmpPath = `${keyPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    await fs.writeFile(tmpPath, newKey.toString('hex'), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    try {
      await fs.chmod(tmpPath, 0o600);
      await fs.rename(tmpPath, keyPath);
    } catch (error) {
      await fs.unlink(tmpPath).catch(() => {});
      throw error;
    }
    await fs.chmod(keyPath, 0o600).catch(() => {});
    return newKey;
  }

  private encryptWithKey(text: string, key: Buffer): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: 16,
    });

    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    return (
      V2_PREFIX +
      iv.toString('hex') +
      ':' +
      authTag.toString('hex') +
      ':' +
      encrypted
    );
  }

  private decryptWithKey(encryptedPayload: string, key: Buffer): string {
    const parts = encryptedPayload.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted data format');
    }

    const iv = Buffer.from(parts[0], 'hex');
    const authTag = Buffer.from(parts[1], 'hex');
    const encrypted = parts[2];

    if (iv.length !== 12 && iv.length !== 16) {
      throw new Error('Invalid IV length: Must be 12 or 16 bytes');
    }

    if (authTag.length !== 16) {
      throw new Error('Invalid authentication tag length: Must be 16 bytes');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: 16,
    });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  private async ensureDirectoryExists(): Promise<void> {
    const dir = path.dirname(this.tokenFilePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  }

  private async loadData(): Promise<Record<string, Record<string, string>>> {
    let data: string;
    try {
      data = await fs.readFile(this.tokenFilePath, 'utf-8');
    } catch (error: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return {};
      }
      throw error;
    }

    try {
      let decrypted: string;
      if (data.startsWith(V2_PREFIX)) {
        const keyHex = (
          await fs.readFile(this.getKeyFilePath(), 'utf-8')
        ).trim();
        const key = Buffer.from(keyHex, 'hex');
        if (key.length !== 32) {
          throw new Error('Invalid keychain key file');
        }
        decrypted = this.decryptWithKey(data.slice(V2_PREFIX.length), key);
      } else {
        // Legacy format (migrated to per-install random key on next write).
        decrypted = this.decryptWithKey(data, this.legacyEncryptionKey);
      }
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      return JSON.parse(decrypted) as Record<string, Record<string, string>>;
    } catch {
      throw new Error(
        `Corrupted credentials file detected at: ${this.tokenFilePath}\n` +
          `Please delete or rename this file to resolve the issue.`,
      );
    }
  }

  private async saveData(
    data: Record<string, Record<string, string>>,
  ): Promise<void> {
    await this.ensureDirectoryExists();
    const key = await this.getOrCreateEncryptionKey();
    const json = JSON.stringify(data, null, 2);
    const encrypted = this.encryptWithKey(json, key);
    const tmpPath = `${this.tokenFilePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    await fs.writeFile(tmpPath, encrypted, { encoding: 'utf-8', mode: 0o600 });
    try {
      await fs.chmod(tmpPath, 0o600);
      await fs.rename(tmpPath, this.tokenFilePath);
    } catch (error) {
      await fs.unlink(tmpPath).catch(() => {});
      throw error;
    }
    await fs.chmod(this.tokenFilePath, 0o600).catch(() => {});
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async getPassword(service: string, account: string): Promise<string | null> {
    const data = await this.loadData();
    return data[service]?.[account] ?? null;
  }

  async setPassword(
    service: string,
    account: string,
    password: string,
  ): Promise<void> {
    return this.runSerialized(async () => {
      const data = await this.loadData();
      if (!data[service]) {
        data[service] = {};
      }
      data[service][account] = password;
      await this.saveData(data);
    });
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    return this.runSerialized(async () => {
      const data = await this.loadData();
      if (data[service] && account in data[service]) {
        delete data[service][account];

        if (Object.keys(data[service]).length === 0) {
          delete data[service];
        }

        if (Object.keys(data).length === 0) {
          try {
            await fs.unlink(this.tokenFilePath);
          } catch (error: unknown) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            const err = error as NodeJS.ErrnoException;
            if (err.code !== 'ENOENT') {
              throw error;
            }
          }
        } else {
          await this.saveData(data);
        }
        return true;
      }
      return false;
    });
  }

  async findCredentials(
    service: string,
  ): Promise<Array<{ account: string; password: string }>> {
    const data = await this.loadData();
    const serviceData = data[service] || {};
    return Object.entries(serviceData).map(([account, password]) => ({
      account,
      password,
    }));
  }
}
