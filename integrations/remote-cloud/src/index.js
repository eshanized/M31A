import process from 'node:process';
import { createRemoteCloudServer } from './server.js';

const botToken = process.env['TELEGRAM_BOT_TOKEN'] ?? '';
const botUsername = process.env['TELEGRAM_BOT_USERNAME'] || undefined;
const webhookSecret = process.env['TELEGRAM_WEBHOOK_SECRET'] || undefined;
const host = process.env['HOST'] || '0.0.0.0';
const port = Number(process.env['PORT'] || '8787');
const dataDir = process.env['DATA_DIR'] || './data';
const enablePolling =
  process.env['TELEGRAM_POLLING'] === 'true' ||
  (!webhookSecret && Boolean(botToken));

const cloud = createRemoteCloudServer({
  botToken,
  botUsername,
  webhookSecret,
  host,
  port,
  dataDir,
  logger: (msg) => process.stderr.write(`[m31a-remote-cloud] ${msg}\n`),
});

const info = await cloud.start();
process.stdout.write(
  `[m31a-remote-cloud] listening on ${info.endpoint}${info.botUsername ? ` (bot: @${info.botUsername})` : ''}\n`,
);

if (enablePolling && botToken) {
  cloud.startPolling();
  process.stdout.write('[m31a-remote-cloud] Telegram long-polling enabled\n');
} else if (!botToken) {
  process.stderr.write(
    '[m31a-remote-cloud] warning: TELEGRAM_BOT_TOKEN not set; running relay HTTP/WS only\n',
  );
}

const shutdown = () => {
  void cloud.stop().finally(() => process.exit(0));
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
