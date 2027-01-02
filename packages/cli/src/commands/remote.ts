/**
 * `m31a remote <setup|start|connect|stop|status|pair|workspaces|config|doctor>` command and handlers.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import prompts from 'prompts';
import type { Argv, CommandModule } from 'yargs';
import {
  AuthType,
  isBinaryAvailable,
  tildeifyPath,
  writeToStderr,
  writeToStdout,
} from '@m31a/core';
import { validateAuthMethod } from '../config/auth.js';
import { loadSettings } from '../config/settings.js';
import { getIconGlyph, resolveCliIconMode } from '../ui/icons/index.js';
import { isWorkspaceTrusted } from '../config/trustedFolders.js';
import {
  buildWorkspaceEntry,
  createPairingChallenge,
  DEFAULT_PAIRING_TTL_MS,
  discoverRemoteGateway,
  GATEWAY_AUTH_SECRET_ACCOUNT,
  generateGatewaySecret,
  isProcessAlive,
  isValidTelegramBotTokenFormat,
  KeychainRemoteSecretStore,
  readRemoteLock,
  redactRemoteSecrets,
  REMOTE_API_VERSION,
  RemoteGatewayServer,
  remoteLockPath,
  RemoteStateStore,
  resolveRemoteDataDir,
  TELEGRAM_BOT_TOKEN_ACCOUNT,
  type RemoteSecretStore,
} from '../remote/index.js';
import { readNumberOption, readStringArgs, readStringOption } from './utils.js';

export interface RemoteCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface RemoteCommandOptions {
  dataDir?: string;
  host?: string;
  port?: number;
  cloud?: boolean;
  cloudUrl?: string;
  mode?: 'serverless' | 'relay';
  tgcloudDir?: string;
  yes?: boolean;
  foreground?: boolean;
  inProcess?: boolean;
  json?: boolean;
  ttlSeconds?: number;
  revoke?: boolean | string;
  list?: boolean;
  id?: string;
  name?: string;
  publicUrl?: string;
  botToken?: string;
  rotateSecret?: boolean;
  approvalTimeoutMs?: number;
  maxConcurrentTasks?: number;
  notificationIntervalMs?: number;
  notifications?: boolean;
  secretStore?: RemoteSecretStore;
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function spawnDetachedGateway(options: {
  dataDir: string;
  port?: number;
  host?: string;
  cloud?: boolean;
  cloudUrl?: string;
}): Promise<boolean> {
  const entryScript = process.argv[1];
  if (!entryScript) {
    return false;
  }
  const logDir = join(options.dataDir, 'logs');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFd = openSync(join(logDir, 'gateway.log'), 'a', 0o600);
  const args = [
    entryScript,
    'remote',
    'start',
    '--foreground',
    '--data-dir',
    options.dataDir,
    ...(options.port !== undefined ? ['--port', String(options.port)] : []),
    ...(options.host ? ['--host', options.host] : []),
    ...(options.cloud ? ['--cloud'] : []),
    ...(options.cloudUrl ? ['--cloud-url', options.cloudUrl] : []),
  ];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      M31A_NO_RELAUNCH: 'true',
    },
  });
  child.unref();

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (discoverRemoteGateway({ dataDir: options.dataDir })) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return Boolean(discoverRemoteGateway({ dataDir: options.dataDir }));
}

function detectTunnelTool(): string | undefined {
  for (const bin of ['cloudflared', 'tailscale', 'caddy', 'nginx']) {
    if (isBinaryAvailable(bin)) {
      return bin;
    }
  }
  return undefined;
}

function resolveTgcloudConfigTarget(overrideDir?: string): string | undefined {
  const candidates = overrideDir
    ? [resolve(overrideDir)]
    : [
        resolve(process.cwd(), 'integrations', 'telegram-serverless'),
        resolve(process.cwd()),
      ];
  for (const base of candidates) {
    const libDir = join(base, 'tgcloud', 'lib');
    if (existsSync(libDir)) {
      return join(libDir, 'config.js');
    }
  }
  return undefined;
}

async function promptText(
  message: string,
  opts: { initial?: string; type?: 'text' | 'password' } = {},
): Promise<string | undefined> {
  const answer: unknown = await prompts({
    type: opts.type ?? 'text',
    name: 'value',
    message,
    ...(opts.initial !== undefined ? { initial: opts.initial } : {}),
  });
  const val = isRecord(answer) ? answer['value'] : undefined;
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

async function verifyBotTokenLive(
  token: string,
  fetchFn: typeof fetch,
): Promise<
  | { ok: true; username?: string }
  | { ok: false; fatal: boolean; reason: string }
> {
  try {
    const resp = await fetchFn(
      `https://api.telegram.org/bot${token.trim()}/getMe`,
      {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      },
    );
    const data: unknown = await resp.json().catch(() => undefined);
    if (resp.ok && isRecord(data) && data['ok'] === true) {
      const result = data['result'];
      const rawUsername = isRecord(result) ? result['username'] : undefined;
      const username =
        typeof rawUsername === 'string' ? rawUsername : undefined;
      return { ok: true, ...(username ? { username } : {}) };
    }
    const rawDesc = isRecord(data) ? data['description'] : undefined;
    const desc = typeof rawDesc === 'string' ? rawDesc : `HTTP ${resp.status}`;
    const fatal = resp.status === 401 || resp.status === 404;
    return {
      ok: false,
      fatal,
      reason: redactRemoteSecrets(desc, [token]),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      fatal: false,
      reason: redactRemoteSecrets(
        error instanceof Error ? error.message : String(error),
        [token],
      ),
    };
  }
}

async function verifyRelayHealthLive(
  cloudUrl: string,
  fetchFn: typeof fetch,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const resp = await fetchFn(`${cloudUrl.replace(/\/+$/, '')}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(3000),
    });
    const data: unknown = await resp.json().catch(() => undefined);
    if (resp.ok && (!isRecord(data) || data['ok'] !== false)) {
      return { ok: true };
    }
    return { ok: false, reason: `HTTP ${resp.status}` };
  } catch (error: unknown) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function shouldRunLiveNetworkProbe(options: RemoteCommandOptions): boolean {
  return Boolean(options.fetchImpl) || process.env['VITEST'] === undefined;
}

async function ensureGatewaySecret(
  secretStore: RemoteSecretStore,
): Promise<{ secret: string; generated: boolean }> {
  const existing = await secretStore.getSecret(GATEWAY_AUTH_SECRET_ACCOUNT);
  if (existing) {
    return { secret: existing, generated: false };
  }
  const secret = generateGatewaySecret();
  await secretStore.setSecret(GATEWAY_AUTH_SECRET_ACCOUNT, secret);
  return { secret, generated: true };
}

export async function runRemoteCommand(
  args: string[],
  io: RemoteCommandIo,
  options: RemoteCommandOptions = {},
): Promise<number> {
  const action = args[0] ?? 'status';
  const dataDir = resolveRemoteDataDir(options.dataDir);
  const store = new RemoteStateStore(dataDir);
  const secretStore = options.secretStore ?? new KeychainRemoteSecretStore();

  switch (action) {
    case 'setup': {
      const cfg = store.getConfig();
      io.writeln('M31A Remote Assistant — Guided Self-Hosted Setup');
      io.writeln('');

      // 1. Gateway authentication secret
      const { secret, generated } = await ensureGatewaySecret(secretStore);
      io.writeln(
        generated
          ? '[1/4] Generated new 256-bit gateway secret in M31A secure storage.'
          : '[1/4] Gateway authentication secret already configured.',
      );

      // 2. Authorized workspace
      if (store.getConfig().workspaces.length === 0) {
        let shouldAddCwd = options.yes || !process.stdin.isTTY;
        if (!shouldAddCwd) {
          const confirmAns: unknown = await prompts({
            type: 'confirm',
            name: 'ok',
            message: `Authorize current directory (${tildeifyPath(process.cwd())}) for remote access?`,
            initial: true,
          });
          shouldAddCwd = isRecord(confirmAns) && confirmAns['ok'] === true;
        }
        if (shouldAddCwd) {
          const ws = buildWorkspaceEntry({ path: process.cwd() });
          store.upsertWorkspace(ws);
          io.writeln(
            `[2/4] Authorized workspace "${ws.id}" -> ${tildeifyPath(ws.path)}`,
          );
        } else {
          io.writeln(
            '[2/4] Skipped workspace registration (add one later with: m31a remote workspaces add <path>).',
          );
        }
      } else {
        io.writeln(
          `[2/4] Authorized workspaces configured (${store.getConfig().workspaces.length}).`,
        );
      }

      // 3. Choose user-hosted cloud backend
      let mode: 'serverless' | 'relay' = options.mode ?? 'serverless';
      if (!options.mode && process.stdin.isTTY && !options.yes) {
        const modeAns: unknown = await prompts({
          type: 'select',
          name: 'mode',
          message: 'Which Telegram backend will you deploy?',
          choices: [
            {
              title:
                'Telegram Serverless (tgcloud — free Telegram hosting + your HTTPS tunnel)',
              value: 'serverless',
            },
            {
              title:
                'Self-Hosted Relay Server (integrations/remote-cloud on your VPS/Docker — no local tunnel needed)',
              value: 'relay',
            },
          ],
          initial: 0,
        });
        const picked = isRecord(modeAns) ? modeAns['mode'] : undefined;
        if (picked === 'serverless' || picked === 'relay') {
          mode = picked;
        }
      }

      if (mode === 'serverless') {
        io.writeln('[3/4] Configuring Telegram Serverless (tgcloud) mode...');
        io.writeln(
          '      Note: Telegram Serverless handles inbound bot commands, while your local gateway needs the Bot API token to send task updates and interactive ACP approval requests.',
        );
        let botToken =
          options.botToken ??
          (await secretStore.getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT)) ??
          undefined;
        if (!botToken && process.stdin.isTTY && !options.yes) {
          io.writeln(
            '      Create your bot in Telegram via @BotFather (/newbot) and copy the Bot API token.',
          );
          botToken = await promptText(
            'Enter your Telegram Bot API token (required for outbound notifications and ACP approvals):',
            { type: 'password' },
          );
        }
        if (!botToken) {
          io.writeErr(
            'Telegram Serverless mode requires a Telegram Bot API token for outbound task notifications and interactive ACP approvals. Pass --bot-token "<digits>:<secret>" or run "m31a remote config set-bot-token", or use "--mode relay" with a self-hosted relay.',
          );
          return 1;
        }
        if (!isValidTelegramBotTokenFormat(botToken)) {
          io.writeErr(
            'Invalid Telegram Bot API token format. Expected <digits>:<secret>.',
          );
          return 1;
        }
        if (shouldRunLiveNetworkProbe(options)) {
          const check = await verifyBotTokenLive(
            botToken,
            options.fetchImpl ?? fetch,
          );
          if (!check.ok) {
            if (check.fatal) {
              io.writeErr(
                `Telegram Bot API token was rejected by Telegram (${check.reason}). Please verify your @BotFather token.`,
              );
              return 1;
            }
            io.writeln(
              `      [warn] Could not reach api.telegram.org to verify bot token (${check.reason}).`,
            );
          } else {
            io.writeln(
              `      Verified Telegram Bot API token${check.username ? ` (@${check.username})` : ''}.`,
            );
          }
        }
        await secretStore.setSecret(
          TELEGRAM_BOT_TOKEN_ACCOUNT,
          botToken.trim(),
        );
        io.writeln('      Saved Telegram Bot API token to secure storage.');

        const tunnelBin = detectTunnelTool();
        let publicUrl = options.publicUrl ?? cfg.publicUrl;
        if (!publicUrl && process.stdin.isTTY && !options.yes) {
          io.writeln(
            tunnelBin
              ? `      Detected "${tunnelBin}" on PATH. Start a tunnel pointing to http://127.0.0.1:${cfg.port}.`
              : `      Install an HTTPS tunnel (e.g. cloudflared tunnel --url http://127.0.0.1:${cfg.port}).`,
          );
          publicUrl = await promptText(
            'Enter your public https:// gateway URL (optional, press Enter to skip for now):',
          );
        }
        if (publicUrl) {
          if (!publicUrl.startsWith('https://')) {
            io.writeErr('Gateway public URL must use https://.');
            return 1;
          }
          store.updateConfig((cur) => ({ ...cur, publicUrl }));
          io.writeln(`      Saved publicUrl: ${publicUrl}`);
        }

        const tgConfigPath = resolveTgcloudConfigTarget(options.tgcloudDir);
        const effectiveUrl =
          publicUrl ?? 'https://replace-with-your-tunnel-url.trycloudflare.com';
        if (tgConfigPath && publicUrl) {
          let writeFile = Boolean(options.yes) || !process.stdin.isTTY;
          if (!writeFile) {
            const wAns: unknown = await prompts({
              type: 'confirm',
              name: 'write',
              message: `Write Telegram Serverless config directly to ${tildeifyPath(tgConfigPath)}?`,
              initial: true,
            });
            writeFile = isRecord(wAns) && wAns['write'] === true;
          }
          if (writeFile) {
            writeFileSync(
              tgConfigPath,
              [
                `export const GATEWAY_URL = ${JSON.stringify(effectiveUrl)};`,
                `export const GATEWAY_SECRET = ${JSON.stringify(secret)};`,
                'export const REQUEST_TIMEOUT_MS = 12000;',
                '',
              ].join('\n'),
              { encoding: 'utf8', mode: 0o600 },
            );
            io.writeln(
              `      Wrote ${tildeifyPath(tgConfigPath)} with your URL and gateway secret.`,
            );
          }
        }

        const pairChallenge = createPairingChallenge(DEFAULT_PAIRING_TTL_MS);
        store.setPendingPairing(pairChallenge.record);
        io.writeln('[4/4] Setup summary & next steps:');
        io.writeln('');
        if (!tgConfigPath || !publicUrl) {
          io.writeln(
            '  1. Start your HTTPS tunnel: cloudflared tunnel --url http://127.0.0.1:' +
              String(cfg.port),
          );
          io.writeln(
            '  2. Copy integrations/telegram-serverless/tgcloud/lib/config.example.js -> config.js:',
          );
          io.writeln(`     GATEWAY_URL = '${effectiveUrl}'`);
          io.writeln(
            '     GATEWAY_SECRET = <run: m31a remote config show-secret>',
          );
          io.writeln('  3. Deploy your bot to Telegram Serverless:');
        } else {
          io.writeln('  1. Deploy your bot to Telegram Serverless:');
        }
        io.writeln(
          '     cd integrations/telegram-serverless && export TGCLOUD_TOKEN="<your-token>" && npx tgcloud push && npx tgcloud migrate',
        );
        const bullet = getIconGlyph('bullet', resolveCliIconMode());
        io.writeln(`  ${bullet} Start your local gateway:  m31a remote start`);
        io.writeln(
          `  ${bullet} Pair in Telegram chat:     /pair ${pairChallenge.code}`,
        );
        return 0;
      }

      // Mode === 'relay'
      io.writeln('[3/4] Configuring Self-Hosted Cloud Relay mode...');
      io.writeln(
        '      In Relay mode, integrations/remote-cloud holds TELEGRAM_BOT_TOKEN and relays outbound notifications and ACP approvals over /ws/tunnel.',
      );
      let cloudUrl = options.cloudUrl ?? cfg.cloudUrl;
      if (!cloudUrl && process.stdin.isTTY && !options.yes) {
        io.writeln(
          '      Host integrations/remote-cloud on your own server/Docker with TELEGRAM_BOT_TOKEN set.',
        );
        cloudUrl = await promptText(
          'Enter your self-hosted relay URL (e.g. https://relay.yourdomain.com):',
        );
      }
      if (!cloudUrl) {
        io.writeErr(
          'Self-Hosted Cloud Relay mode requires a relay URL (--cloud-url https://your-relay.example.com) so outbound notifications and ACP approvals can be delivered.',
        );
        return 1;
      }
      if (!cloudUrl.startsWith('https://') && !cloudUrl.startsWith('http://')) {
        io.writeErr('Cloud relay URL must use https:// or http://.');
        return 1;
      }
      if (shouldRunLiveNetworkProbe(options)) {
        const relayCheck = await verifyRelayHealthLive(
          cloudUrl,
          options.fetchImpl ?? fetch,
        );
        if (!relayCheck.ok) {
          io.writeln(
            `      [warn] Cloud relay health check at ${cloudUrl} did not succeed yet (${relayCheck.reason}). Ensure it is running before running "m31a remote connect".`,
          );
        } else {
          io.writeln(`      Verified cloud relay health at ${cloudUrl}.`);
        }
      }
      store.updateConfig((cur) => ({ ...cur, cloudUrl }));
      io.writeln(`      Saved cloudUrl: ${cloudUrl}`);

      const relayChallenge = createPairingChallenge(DEFAULT_PAIRING_TTL_MS);
      store.setPendingPairing(relayChallenge.record);
      io.writeln('[4/4] Setup summary & next steps:');
      io.writeln('');
      io.writeln(
        '  1. Deploy integrations/remote-cloud with your TELEGRAM_BOT_TOKEN.',
      );
      io.writeln(
        cloudUrl
          ? `  2. Connect this workstation: m31a remote connect`
          : '  2. Connect this workstation: m31a remote connect --cloud-url https://<your-relay>',
      );
      io.writeln(
        `  3. Open the printed deep link or send the /pair command in Telegram.`,
      );
      return 0;
    }

    case 'start': {
      const existing = discoverRemoteGateway({ dataDir });
      if (existing && !options.foreground && !options.inProcess) {
        io.writeln(
          `remote gateway already running at ${existing.httpEndpoint} (pid ${existing.info.pid})`,
        );
        return 0;
      }

      const { secret, generated } = await ensureGatewaySecret(secretStore);
      if (generated) {
        io.writeln(
          'Generated a new gateway authentication secret in M31A secure storage.',
        );
        io.writeln(
          'Run "m31a remote config show-secret" when configuring Telegram Serverless.',
        );
      }

      if (!options.foreground && !options.inProcess) {
        const started = await spawnDetachedGateway({
          dataDir,
          port: options.port,
          host: options.host,
          cloud: options.cloud,
          cloudUrl: options.cloudUrl,
        });
        const discovered = discoverRemoteGateway({ dataDir });
        if (!started || !discovered) {
          io.writeErr('failed to start background remote gateway daemon');
          return 1;
        }
        io.writeln(
          `remote gateway started at ${discovered.httpEndpoint} (pid ${discovered.info.pid})`,
        );
        return 0;
      }

      const resolvedCloudUrl =
        options.cloudUrl ??
        process.env['M31A_REMOTE_CLOUD_URL'] ??
        store.getConfig().cloudUrl;

      if ((options.cloud || options.cloudUrl) && !resolvedCloudUrl) {
        io.writeErr(
          'No cloud relay URL configured. Pass --cloud-url <https://your-relay>, set M31A_REMOTE_CLOUD_URL, or run "m31a remote setup".',
        );
        return 1;
      }

      const server = new RemoteGatewayServer({
        dataDir,
        host: options.host,
        port: options.port,
        gatewaySecret: secret,
        cloudUrl: resolvedCloudUrl,
        connectToCloud: Boolean(options.cloud || options.cloudUrl),
        secretStore,
        logger: (msg) => io.writeErr(msg),
      });
      const runtime = await server.start();
      io.writeln(`remote gateway listening on ${runtime.endpoint}`);
      if (options.foreground) {
        await new Promise<void>((resolve) => {
          const shutdown = () => {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            void server.stop().finally(resolve);
          };
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
        });
      }
      return 0;
    }

    case 'connect': {
      const currentCfg = store.getConfig();
      const cloudUrl =
        options.cloudUrl ??
        process.env['M31A_REMOTE_CLOUD_URL'] ??
        currentCfg.cloudUrl;

      if (!cloudUrl) {
        io.writeErr(
          'No self-hosted cloud relay URL configured. Pass --cloud-url <https://your-relay>, set M31A_REMOTE_CLOUD_URL, or run "m31a remote setup".',
        );
        return 1;
      }

      if (!cloudUrl.startsWith('https://') && !cloudUrl.startsWith('http://')) {
        io.writeErr(`Invalid cloud URL: ${cloudUrl}`);
        return 1;
      }

      const { secret } = await ensureGatewaySecret(secretStore);
      if (currentCfg.workspaces.length === 0) {
        const autoWs = buildWorkspaceEntry({ path: process.cwd() });
        store.upsertWorkspace(autoWs);
        io.writeln(
          `[info] Registered current workspace "${autoWs.id}" (${tildeifyPath(autoWs.path)})`,
        );
      }

      const ttlMs =
        options.ttlSeconds !== undefined
          ? Math.max(30, options.ttlSeconds) * 1000
          : DEFAULT_PAIRING_TTL_MS;
      const { code, record } = createPairingChallenge(ttlMs);
      store.setPendingPairing(record);

      const server = new RemoteGatewayServer({
        dataDir,
        host: options.host,
        port: options.port ?? 0,
        gatewaySecret: secret,
        cloudUrl,
        connectToCloud: true,
        secretStore,
        logger: (msg) => io.writeErr(msg),
      });
      const runtime = await server.start();

      io.writeln(`M31A Remote Gateway listening on ${runtime.endpoint}`);
      io.writeln(`Connected to M31A Cloud Relay: ${cloudUrl}`);
      if (runtime.gatewayId) {
        io.writeln(`Gateway ID: ${runtime.gatewayId}`);
      }
      io.writeln('');
      if (runtime.botUsername && runtime.gatewayId) {
        io.writeln('Open Telegram to connect immediately:');
        io.writeln(
          `  https://t.me/${runtime.botUsername}?start=pair_${runtime.gatewayId}_${code}`,
        );
        io.writeln('');
      }
      io.writeln('Or send this command to the M31A bot in a private chat:');
      io.writeln(
        `  /pair ${runtime.gatewayId ? `${runtime.gatewayId}.${code}` : code}`,
      );
      io.writeln('');
      io.writeln(
        `Pairing code expires at ${new Date(record.expiresAt).toISOString()}.`,
      );

      if (!options.inProcess) {
        await new Promise<void>((resolve) => {
          const shutdown = () => {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            void server.stop().finally(resolve);
          };
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
        });
      }
      return 0;
    }

    case 'stop': {
      const lockFile = remoteLockPath(dataDir);
      const info = readRemoteLock(lockFile);
      if (!info || !isProcessAlive(info.pid)) {
        io.writeln('remote gateway not running');
        return 0;
      }
      try {
        process.kill(info.pid, 'SIGTERM');
      } catch (error: unknown) {
        io.writeErr(
          `failed to stop remote gateway pid ${info.pid}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && isProcessAlive(info.pid)) {
        await new Promise((r) => setTimeout(r, 100));
      }
      io.writeln(`sent SIGTERM to remote gateway pid ${info.pid}`);
      return 0;
    }

    case 'status': {
      const discovery = discoverRemoteGateway({ dataDir });
      const cfg = store.getConfig();
      const pairedUsers = store.listPairedUsers();
      const sessions = store.listSessions();
      let health: Record<string, unknown> | undefined;

      if (discovery) {
        try {
          const fetchFn = options.fetchImpl ?? fetch;
          const resp = await fetchFn(
            `${discovery.httpEndpoint}/${REMOTE_API_VERSION}/health`,
            { signal: AbortSignal.timeout(2000) },
          );
          if (resp.ok) {
            const data: unknown = await resp.json();
            if (isRecord(data)) {
              health = data;
            }
          }
        } catch {
          // Gateway may be shutting down
        }
      }

      if (options.json) {
        io.writeln(
          JSON.stringify(
            {
              running: Boolean(discovery),
              endpoint: discovery?.httpEndpoint ?? null,
              pid: discovery?.info.pid ?? null,
              host: discovery?.host ?? cfg.host,
              port: discovery?.port ?? cfg.port,
              publicUrl: cfg.publicUrl ?? null,
              pairedUsersCount: pairedUsers.length,
              workspacesCount: cfg.workspaces.length,
              sessionsCount: sessions.length,
              health: health ?? null,
            },
            null,
            2,
          ),
        );
        return 0;
      }

      if (!discovery) {
        io.writeln('remote gateway: not running');
      } else {
        io.writeln(
          `remote gateway: running at ${discovery.httpEndpoint} (pid ${discovery.info.pid})`,
        );
      }
      io.writeln(`configured bind: ${cfg.host}:${cfg.port}`);
      io.writeln(`public url: ${cfg.publicUrl ?? '(not configured)'}`);
      if (cfg.cloudUrl) {
        io.writeln(`cloud relay url: ${cfg.cloudUrl}`);
      }
      io.writeln(`workspaces: ${cfg.workspaces.length}`);
      io.writeln(`paired users: ${pairedUsers.length}`);
      io.writeln(`saved sessions: ${sessions.length}`);
      if (!discovery && cfg.workspaces.length === 0) {
        io.writeln('hint: run "m31a remote setup" for guided setup');
      }
      if (health) {
        io.writeln(
          `acp connected: ${String(health['acpConnected'] ?? false)}, active tasks: ${String(health['activeTasks'] ?? 0)}, queued: ${String(health['queuedTasks'] ?? 0)}`,
        );
        if ('outboundNotificationsReady' in health) {
          io.writeln(
            `outbound notifications: ${health['outboundNotificationsReady'] ? 'ready' : 'DEGRADED'} (transport: ${String(health['notificationTransport'] ?? 'none')})`,
          );
        }
      }
      return 0;
    }

    case 'pair': {
      if (options.list) {
        const users = store.listPairedUsers();
        if (users.length === 0) {
          io.writeln('No paired Telegram users.');
          return 0;
        }
        for (const u of users) {
          io.writeln(
            `user=${u.telegramUserId} chat=${u.chatId} pairedAt=${new Date(u.pairedAt).toISOString()}${u.label ? ` label="${u.label}"` : ''}`,
          );
        }
        return 0;
      }

      if (options.revoke !== undefined && options.revoke !== false) {
        if (
          typeof options.revoke === 'string' &&
          /^\d+$/.test(options.revoke)
        ) {
          const userId = Number(options.revoke);
          const removed = store.revokePairedUser(userId);
          io.writeln(
            removed
              ? `Revoked pairing for Telegram user ${userId}.`
              : `No pairing found for Telegram user ${userId}.`,
          );
          return removed ? 0 : 1;
        }
        const count = store.revokeAllPairedUsers();
        io.writeln(`Revoked ${count} paired Telegram user(s).`);
        return 0;
      }

      const ttlMs =
        options.ttlSeconds !== undefined
          ? Math.max(30, options.ttlSeconds) * 1000
          : DEFAULT_PAIRING_TTL_MS;
      const { code, record } = createPairingChallenge(ttlMs);
      store.setPendingPairing(record);
      const ttlMin = Math.round(ttlMs / 60_000);
      io.writeln('One-time Telegram pairing code generated (single-use):');
      io.writeln('');
      io.writeln(`  /pair ${code}`);
      io.writeln('');
      io.writeln(
        `Expires at ${new Date(record.expiresAt).toISOString()} (~${ttlMin} min).`,
      );
      io.writeln('Send this command to your Telegram bot in a private chat.');
      return 0;
    }

    case 'workspaces': {
      const sub = args[1] ?? 'list';
      switch (sub) {
        case 'list': {
          const workspaces = store.getConfig().workspaces;
          if (workspaces.length === 0) {
            io.writeln(
              'No workspaces configured. Add one with: m31a remote workspaces add <path> [--id <id>]',
            );
            return 0;
          }
          for (const ws of workspaces) {
            io.writeln(`${ws.id}  ${ws.name}  (${tildeifyPath(ws.path)})`);
          }
          return 0;
        }
        case 'add': {
          const argA = args[2];
          const argB = args[3];
          if (!argA) {
            io.writeErr(
              'usage: m31a remote workspaces add <path> [--id <id>] [--name <name>]\n' +
                '   or: m31a remote workspaces add <id> <path> [--name <name>]',
            );
            return 1;
          }
          const explicitId = argB ? argA : options.id;
          const rawPath = argB ?? argA;
          try {
            const entry = buildWorkspaceEntry({
              id: explicitId,
              name: options.name,
              path: rawPath,
            });
            store.upsertWorkspace(entry);
            io.writeln(
              `Added workspace "${entry.id}" (${entry.name}) -> ${tildeifyPath(entry.path)}`,
            );
            return 0;
          } catch (error: unknown) {
            io.writeErr(error instanceof Error ? error.message : String(error));
            return 1;
          }
        }
        case 'remove': {
          const targetId = args[2];
          if (!targetId) {
            io.writeErr('usage: m31a remote workspaces remove <id>');
            return 1;
          }
          const { removed } = store.removeWorkspace(targetId);
          if (!removed) {
            io.writeErr(`Workspace "${targetId}" not found.`);
            return 1;
          }
          io.writeln(`Removed workspace "${targetId}".`);
          return 0;
        }
        default:
          io.writeErr('usage: m31a remote workspaces <list|add|remove>');
          return 1;
      }
    }

    case 'config': {
      const sub = args[1] ?? 'show';
      if (sub === 'show-secret') {
        const { secret, generated } = await ensureGatewaySecret(secretStore);
        if (generated) {
          io.writeln('Generated new gateway authentication secret.');
        }
        io.writeln(secret);
        return 0;
      }

      if (sub === 'rotate-secret' || options.rotateSecret) {
        const secret = generateGatewaySecret();
        await secretStore.setSecret(GATEWAY_AUTH_SECRET_ACCOUNT, secret);
        io.writeln('Rotated gateway authentication secret in secure storage.');
        io.writeln(
          'Update GATEWAY_SECRET in your Telegram Serverless config and run "npx tgcloud push".',
        );
        return 0;
      }

      if (sub === 'set-bot-token') {
        let token: string | undefined = options.botToken ?? args[2];
        if (!token && process.stdin.isTTY) {
          const answer: unknown = await prompts({
            type: 'password',
            name: 'token',
            message: 'Enter Telegram Bot API token (from @BotFather):',
          });
          const rawToken = isRecord(answer) ? answer['token'] : undefined;
          token = typeof rawToken === 'string' ? rawToken : undefined;
        }
        if (!token || !isValidTelegramBotTokenFormat(token)) {
          io.writeErr(
            'Invalid or missing Telegram Bot API token. Expected format <digits>:<secret>.',
          );
          return 1;
        }
        await secretStore.setSecret(TELEGRAM_BOT_TOKEN_ACCOUNT, token.trim());
        io.writeln('Saved Telegram Bot API token to M31A secure storage.');
        return 0;
      }

      if (sub === 'clear-bot-token') {
        await secretStore.deleteSecret(TELEGRAM_BOT_TOKEN_ACCOUNT);
        io.writeln('Removed Telegram Bot API token from M31A secure storage.');
        return 0;
      }

      if (sub === 'set' || sub === 'show') {
        if (options.botToken) {
          if (!isValidTelegramBotTokenFormat(options.botToken)) {
            io.writeErr(
              'Invalid Telegram Bot API token format. Expected <digits>:<secret>.',
            );
            return 1;
          }
          await secretStore.setSecret(
            TELEGRAM_BOT_TOKEN_ACCOUNT,
            options.botToken.trim(),
          );
          io.writeln('Saved Telegram Bot API token to M31A secure storage.');
        }

        if (
          options.host !== undefined ||
          options.port !== undefined ||
          options.publicUrl !== undefined ||
          options.cloudUrl !== undefined ||
          options.approvalTimeoutMs !== undefined ||
          options.maxConcurrentTasks !== undefined ||
          options.notificationIntervalMs !== undefined ||
          options.notifications !== undefined
        ) {
          if (options.publicUrl && !options.publicUrl.startsWith('https://')) {
            io.writeErr(
              'Gateway public URL must use https:// (managed by your tunnel or reverse proxy).',
            );
            return 1;
          }
          if (
            options.cloudUrl &&
            !options.cloudUrl.startsWith('https://') &&
            !options.cloudUrl.startsWith('http://')
          ) {
            io.writeErr('Cloud relay URL must use https:// or http://.');
            return 1;
          }
          try {
            store.updateConfig((cur) => ({
              ...cur,
              ...(options.host !== undefined ? { host: options.host } : {}),
              ...(options.port !== undefined ? { port: options.port } : {}),
              ...(options.publicUrl !== undefined
                ? { publicUrl: options.publicUrl }
                : {}),
              ...(options.cloudUrl !== undefined
                ? { cloudUrl: options.cloudUrl }
                : {}),
              ...(options.approvalTimeoutMs !== undefined
                ? { approvalTimeoutMs: options.approvalTimeoutMs }
                : {}),
              ...(options.maxConcurrentTasks !== undefined
                ? { maxConcurrentTasks: options.maxConcurrentTasks }
                : {}),
              ...(options.notificationIntervalMs !== undefined
                ? { notificationIntervalMs: options.notificationIntervalMs }
                : {}),
              ...(options.notifications !== undefined
                ? { notificationsEnabled: options.notifications }
                : {}),
            }));
          } catch (error: unknown) {
            io.writeErr(error instanceof Error ? error.message : String(error));
            return 1;
          }
        }

        const cfg = store.getConfig();
        const hasBotToken = Boolean(
          await secretStore.getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT),
        );
        const hasSecret = Boolean(
          await secretStore.getSecret(GATEWAY_AUTH_SECRET_ACCOUNT),
        );
        io.writeln(
          `gatewayId: ${cfg.gatewayId ?? '(auto-generated on connect)'}`,
        );
        io.writeln(`host: ${cfg.host}`);
        io.writeln(`port: ${cfg.port}`);
        io.writeln(`publicUrl: ${cfg.publicUrl ?? '(not set)'}`);
        io.writeln(`cloudUrl: ${cfg.cloudUrl ?? '(default)'}`);
        io.writeln(`approvalTimeoutMs: ${cfg.approvalTimeoutMs}`);
        io.writeln(`maxConcurrentTasks: ${cfg.maxConcurrentTasks}`);
        io.writeln(`notificationIntervalMs: ${cfg.notificationIntervalMs}`);
        io.writeln(`notificationsEnabled: ${cfg.notificationsEnabled}`);
        io.writeln(`botTokenConfigured: ${hasBotToken}`);
        io.writeln(`gatewaySecretConfigured: ${hasSecret}`);
        io.writeln(`workspaces: ${cfg.workspaces.length}`);
        return 0;
      }

      io.writeErr(
        'usage: m31a remote config <show|set|set-bot-token|clear-bot-token|rotate-secret|show-secret>',
      );
      return 1;
    }

    case 'doctor': {
      let issues = 0;
      const cfg = store.getConfig();
      const botToken = await secretStore.getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT);
      const gatewaySecret = await secretStore.getSecret(
        GATEWAY_AUTH_SECRET_ACCOUNT,
      );

      if (gatewaySecret) {
        io.writeln('[ok] Gateway auth secret is configured.');
      } else {
        issues += 1;
        io.writeln(
          '[warn] Gateway auth secret missing. Run: m31a remote config rotate-secret',
        );
      }

      const fetchFn = options.fetchImpl ?? fetch;
      const runLiveProbe = shouldRunLiveNetworkProbe(options);

      if (!cfg.notificationsEnabled) {
        issues += 1;
        io.writeln(
          '[fail] Outbound Telegram notifications are disabled (notificationsEnabled=false). Inbound commands work, but task updates and ACP approval prompts cannot be delivered (degraded mode).',
        );
      }

      const hasValidBotToken = Boolean(
        botToken && isValidTelegramBotTokenFormat(botToken),
      );
      if (botToken && !hasValidBotToken) {
        issues += 1;
        io.writeln(
          '[fail] Stored Telegram Bot API token has invalid format. Run: m31a remote config set-bot-token',
        );
      } else if (botToken && hasValidBotToken) {
        if (runLiveProbe) {
          const check = await verifyBotTokenLive(botToken, fetchFn);
          if (check.ok) {
            io.writeln(
              `[ok] Telegram Bot API token is configured and verified${check.username ? ` (@${check.username})` : ''}.`,
            );
          } else if (check.fatal) {
            issues += 1;
            io.writeln(
              `[fail] Telegram Bot API token was rejected by Telegram (${check.reason}). Run: m31a remote config set-bot-token`,
            );
          } else {
            issues += 1;
            io.writeln(
              `[warn] Telegram Bot API token configured, but verification failed (${check.reason}).`,
            );
          }
        } else {
          io.writeln('[ok] Telegram Bot API token is configured.');
        }
      }

      if (cfg.cloudUrl) {
        if (runLiveProbe) {
          const relayCheck = await verifyRelayHealthLive(cfg.cloudUrl, fetchFn);
          if (relayCheck.ok) {
            io.writeln(
              `[ok] Using M31A Cloud Relay (${cfg.cloudUrl}; verified reachable).`,
            );
          } else {
            issues += 1;
            io.writeln(
              `[warn] Using M31A Cloud Relay (${cfg.cloudUrl}), but health check failed (${relayCheck.reason}).`,
            );
          }
        } else if (!hasValidBotToken) {
          io.writeln(
            `[ok] Using M31A Cloud Relay (${cfg.cloudUrl}); local Bot API token optional.`,
          );
        }
      } else if (!hasValidBotToken) {
        issues += 1;
        io.writeln(
          '[warn] Telegram Bot API token missing or invalid, and no Cloud Relay URL is configured.',
        );
        io.writeln(
          '[warn] Degraded mode: inbound commands may work, but outbound notifications and interactive ACP approvals CANNOT be delivered (approvals will fail closed).',
        );
        io.writeln(
          '       Fix: run "m31a remote config set-bot-token" (Serverless) or "m31a remote setup --mode relay --cloud-url <url>" (Relay).',
        );
      }

      if (cfg.publicUrl && !hasValidBotToken) {
        io.writeln(
          cfg.cloudUrl
            ? '[warn] Public HTTPS URL is set without a local Bot API token. Starting without "--cloud" (Serverless mode) will run in degraded notification mode.'
            : '[warn] Public HTTPS URL is set without a local Bot API token; Serverless outbound notifications and ACP approvals will fail closed.',
        );
      }

      if (cfg.publicUrl) {
        if (cfg.publicUrl.startsWith('https://')) {
          io.writeln(`[ok] Public HTTPS URL configured: ${cfg.publicUrl}`);
        } else {
          issues += 1;
          io.writeln(`[fail] Public URL must use https://: ${cfg.publicUrl}`);
        }
      } else {
        io.writeln(
          '[info] Public HTTPS URL not set in local config (ensure your HTTPS tunnel points to the loopback gateway).',
        );
      }

      const settings = loadSettings();
      const selectedAuth =
        settings.merged.security.auth.selectedType || AuthType.USE_NVIDIA_NIM;
      const authError = await validateAuthMethod(selectedAuth);
      if (authError) {
        issues += 1;
        io.writeln(`[fail] M31A provider auth: ${authError}`);
      } else {
        io.writeln(`[ok] M31A provider auth valid (${selectedAuth}).`);
      }

      if (cfg.workspaces.length === 0) {
        issues += 1;
        io.writeln(
          '[warn] No workspaces registered. Run: m31a remote workspaces add <path>',
        );
      } else {
        for (const ws of cfg.workspaces) {
          const trust = isWorkspaceTrusted(settings.merged, ws.path);
          const trustLabel =
            trust.isTrusted === true
              ? 'trusted'
              : trust.isTrusted === false
                ? 'untrusted'
                : 'unspecified';
          io.writeln(
            `[ok] Workspace "${ws.id}" -> ${tildeifyPath(ws.path)} (trust: ${trustLabel})`,
          );
        }
      }

      const paired = store.listPairedUsers();
      io.writeln(
        paired.length > 0
          ? `[ok] Paired Telegram user(s): ${paired.length}`
          : '[info] No Telegram users paired yet. Run: m31a remote pair',
      );

      const running = discoverRemoteGateway({ dataDir });
      if (running) {
        io.writeln(
          `[ok] Gateway daemon running at ${running.httpEndpoint} (pid ${running.info.pid})`,
        );
        if (options.fetchImpl || process.env['VITEST'] === undefined) {
          try {
            const hResp = await fetchFn(
              `${running.httpEndpoint}/${REMOTE_API_VERSION}/health`,
              { signal: AbortSignal.timeout(2000) },
            );
            const hData: unknown = await hResp.json().catch(() => undefined);
            if (
              hResp.ok &&
              isRecord(hData) &&
              hData['outboundNotificationsReady'] === false
            ) {
              issues += 1;
              io.writeln(
                `[fail] Running gateway reports degraded outbound notifications (transport=${String(hData['notificationTransport'] ?? 'none')}); ACP approval prompts cannot be delivered.`,
              );
            }
          } catch {
            // Gateway may have just stopped
          }
        }
      } else {
        io.writeln('[info] Gateway daemon is currently stopped.');
      }

      return issues > 0 ? 1 : 0;
    }

    default:
      io.writeErr(
        'usage: m31a remote <setup|start|connect|stop|status|pair|workspaces|config|doctor>',
      );
      return 1;
  }
}

export const remoteCommand: CommandModule = {
  command: 'remote [args..]',
  describe: 'Manage the M31A Remote Assistant gateway and Telegram pairing.',
  builder: (yargs: Argv) =>
    yargs
      .positional('args', {
        describe:
          'subcommand (setup, start, connect, stop, status, pair, workspaces, config, doctor)',
        type: 'string',
      })
      .option('data-dir', {
        type: 'string',
        description: 'Remote gateway data directory override.',
      })
      .option('host', {
        type: 'string',
        description: 'Gateway bind host (defaults to 127.0.0.1).',
      })
      .option('port', {
        type: 'number',
        description: 'Gateway bind port (defaults to 38470).',
      })
      .option('foreground', {
        type: 'boolean',
        default: false,
        description: 'Run the remote gateway in the foreground.',
      })
      .option('json', {
        type: 'boolean',
        default: false,
        description: 'Output status as JSON.',
      })
      .option('ttl', {
        type: 'number',
        description: 'Pairing code TTL in seconds.',
      })
      .option('revoke', {
        type: 'string',
        description: 'Revoke a paired Telegram user ID (or "all").',
      })
      .option('list', {
        type: 'boolean',
        default: false,
        description: 'List paired users.',
      })
      .option('id', {
        type: 'string',
        description: 'Workspace identifier.',
      })
      .option('name', {
        type: 'string',
        description: 'Workspace display name.',
      })
      .option('public-url', {
        type: 'string',
        description: 'Public HTTPS URL exposing the local gateway.',
      })
      .option('cloud', {
        type: 'boolean',
        default: false,
        description: 'Connect outbound WebSocket tunnel to M31A Remote Cloud.',
      })
      .option('cloud-url', {
        type: 'string',
        description: 'M31A Remote Cloud base URL override.',
      })
      .option('bot-token', {
        type: 'string',
        description: 'Telegram Bot API token from @BotFather.',
      })
      .option('rotate-secret', {
        type: 'boolean',
        default: false,
        description: 'Generate a new gateway authentication secret.',
      })
      .option('approval-timeout-ms', {
        type: 'number',
        description: 'Pending approval timeout in milliseconds.',
      })
      .option('max-concurrent-tasks', {
        type: 'number',
        description: 'Maximum concurrent tasks across sessions.',
      })
      .option('notification-interval-ms', {
        type: 'number',
        description: 'Progress notification batching interval in milliseconds.',
      })
      .option('notifications', {
        type: 'boolean',
        description: 'Enable or disable outbound Telegram notifications.',
      })
      .option('mode', {
        type: 'string',
        choices: ['serverless', 'relay'],
        description:
          'Setup deployment mode ("serverless" for tgcloud or "relay" for self-hosted remote-cloud).',
      })
      .option('tgcloud-dir', {
        type: 'string',
        description:
          'Path to integrations/telegram-serverless for auto-writing tgcloud/lib/config.js during setup.',
      })
      .option('yes', {
        type: 'boolean',
        default: false,
        description:
          'Accept safe setup defaults without interactive confirmation.',
      }),
  handler: async (argv) => {
    const rawNotifications = argv['notifications'];
    const notificationsVal =
      typeof rawNotifications === 'boolean' ? rawNotifications : undefined;
    const revokeRaw = argv['revoke'];
    const revokeOption =
      typeof revokeRaw === 'string'
        ? revokeRaw
        : argv['revoke'] === true
          ? true
          : undefined;
    const result = await runRemoteCommand(
      readStringArgs(argv['args']),
      {
        writeln: (text) => writeToStdout(`${text ?? ''}\n`),
        writeErr: (text) => writeToStderr(`${text}\n`),
      },
      {
        dataDir: readStringOption(argv, 'data-dir'),
        host: readStringOption(argv, 'host'),
        port: readNumberOption(argv, 'port'),
        cloud: Boolean(argv['cloud']),
        cloudUrl: readStringOption(argv, 'cloud-url'),
        foreground: Boolean(argv['foreground']),
        json: Boolean(argv['json']),
        ttlSeconds: readNumberOption(argv, 'ttl'),
        revoke: revokeOption,
        list: Boolean(argv['list']),
        id: readStringOption(argv, 'id'),
        name: readStringOption(argv, 'name'),
        publicUrl: readStringOption(argv, 'public-url'),
        botToken: readStringOption(argv, 'bot-token'),
        rotateSecret: Boolean(argv['rotate-secret']),
        approvalTimeoutMs: readNumberOption(argv, 'approval-timeout-ms'),
        maxConcurrentTasks: readNumberOption(argv, 'max-concurrent-tasks'),
        notificationIntervalMs: readNumberOption(
          argv,
          'notification-interval-ms',
        ),
        notifications: notificationsVal,
        mode:
          argv['mode'] === 'serverless' || argv['mode'] === 'relay'
            ? argv['mode']
            : undefined,
        tgcloudDir: readStringOption(argv, 'tgcloud-dir'),
        yes: Boolean(argv['yes']),
      },
    );
    if (result !== 0) {
      process.exitCode = result;
    }
  },
};
