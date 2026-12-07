const MAX_TELEGRAM_TEXT = 3900;

export const TELEGRAM_BOT_COMMANDS = [
  { command: 'start', description: 'Connection status & quick pairing' },
  { command: 'help', description: 'Show all M31A Remote commands' },
  { command: 'pair', description: 'Pair workstation (/pair gwId.code)' },
  { command: 'workspaces', description: 'List authorized workspaces' },
  { command: 'use', description: 'Select active workspace (/use id)' },
  { command: 'task', description: 'Submit a task to M31A' },
  { command: 'new', description: 'Start a fresh M31A session' },
  { command: 'sessions', description: 'List saved remote sessions' },
  { command: 'resume', description: 'Resume a session (/resume id)' },
  { command: 'status', description: 'Gateway & recent task status' },
  { command: 'summary', description: 'Get latest or specific task summary' },
  { command: 'result', description: 'Get latest or specific task output' },
  { command: 'cancel', description: 'Cancel active or specific task' },
  { command: 'disconnect', description: 'Unlink Telegram from workstation' },
];

export function parseTelegramCommand(rawText) {
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text) {
    return { type: 'empty' };
  }

  if (!text.startsWith('/')) {
    return { type: 'text', text };
  }

  const spaceIdx = text.search(/\s/);
  const head = (spaceIdx === -1 ? text : text.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : text.slice(spaceIdx + 1).trim();
  const command = head.split('@')[0];

  return {
    type: 'command',
    command,
    argsText: rest,
    args: rest ? rest.split(/\s+/) : [],
  };
}

export function parseCloudPairInput(rawArgs) {
  const clean = typeof rawArgs === 'string' ? rawArgs.trim() : '';
  if (!clean) {
    return null;
  }

  const deepLinkMatch = /^pair_(gw_[a-zA-Z0-9-]+)_([a-zA-Z0-9]{8,128})$/.exec(
    clean,
  );
  if (deepLinkMatch) {
    return {
      gatewayId: deepLinkMatch[1],
      code: deepLinkMatch[2],
    };
  }

  const dotMatch = /^(gw_[a-zA-Z0-9-]+)\.([a-zA-Z0-9]{8,128})$/.exec(clean);
  if (dotMatch) {
    return {
      gatewayId: dotMatch[1],
      code: dotMatch[2],
    };
  }

  const parts = clean.split(/\s+/);
  if (
    parts.length === 2 &&
    /^gw_[a-zA-Z0-9-]+$/.test(parts[0]) &&
    /^[a-zA-Z0-9]{8,128}$/.test(parts[1])
  ) {
    return {
      gatewayId: parts[0],
      code: parts[1],
    };
  }

  return null;
}

export function truncateTelegramMessage(text, limit = MAX_TELEGRAM_TEXT) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (clean.length <= limit) {
    return clean;
  }
  return `${clean.slice(0, Math.max(0, limit - 24))}\n\n[output truncated]`;
}

export function splitTelegramMessage(text, chunkLimit = MAX_TELEGRAM_TEXT) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) {
    return ['(empty)'];
  }
  if (clean.length <= chunkLimit) {
    return [clean];
  }
  const chunks = [];
  let cursor = 0;
  while (cursor < clean.length && chunks.length < 4) {
    chunks.push(clean.slice(cursor, cursor + chunkLimit));
    cursor += chunkLimit;
  }
  if (cursor < clean.length) {
    chunks[chunks.length - 1] =
      `${chunks[chunks.length - 1].slice(0, chunkLimit - 40)}\n\n[output truncated; inspect locally in M31A]`;
  }
  return chunks;
}

export function formatWelcomeText(isPaired, selectedWorkspaceId, gatewayId) {
  const lines = [
    'M31A Remote Assistant',
    '',
    'Control your local M31A coding agent securely from Telegram.',
  ];
  if (!isPaired) {
    lines.push(
      '',
      'To connect your workstation:',
      '1. Run `m31a remote connect` in your project directory.',
      '2. Open the printed link or send the `/pair <gatewayId>.<code>` command here.',
    );
  } else {
    lines.push(
      '',
      'Pairing status: Connected',
      `Gateway ID: ${gatewayId}`,
      `Selected workspace: ${selectedWorkspaceId || '(none — run /workspaces)'}`,
      '',
      'Send any message to start a task, or /help for all commands.',
    );
  }
  return lines.join('\n');
}

export function formatHelpText() {
  return [
    'M31A Remote Assistant Commands',
    '',
    '/start — Connection status and quick pairing',
    '/help — Show this help message',
    '/pair <gatewayId>.<code> — Link your local M31A workstation',
    '/workspaces — List authorized workspaces on your workstation',
    '/use <workspace> — Select the active workspace',
    '/task <prompt> — Submit a development task to M31A',
    '/new — Start a fresh M31A session in the active workspace',
    '/sessions — List available remote M31A sessions',
    '/resume <id> — Resume an existing M31A session',
    '/status [id] — Inspect gateway and current/specific task status',
    '/summary — Retrieve the latest task summary',
    '/result <id> — Retrieve the final output of a task',
    '/cancel [id] — Cancel the active or specified task',
    '/disconnect — Unlink your Telegram account',
    '',
    'Tip: Once paired with an active workspace, plain messages are also sent as prompts to M31A.',
  ].join('\n');
}

export function formatWorkspaceList(workspaces, selectedId) {
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    return [
      'No authorized workspaces are configured on your M31A workstation.',
      '',
      'Add one locally with:',
      'm31a remote workspaces add <path>',
    ].join('\n');
  }
  const lines = ['Available workspaces:', ''];
  workspaces.forEach((ws, index) => {
    const marker =
      selectedId && ws.id.toLowerCase() === selectedId.toLowerCase()
        ? ' (selected)'
        : '';
    lines.push(`${index + 1}. ${ws.id}${marker}`);
    lines.push(`   ${ws.name} — ${ws.displayPath}`);
  });
  lines.push('', 'Select a workspace using:', '/use <workspace-id>');
  return lines.join('\n');
}

export function parseApprovalCallbackData(data) {
  if (typeof data !== 'string' || data.length > 64) {
    return null;
  }
  const match = /^ap:(a|r):([a-zA-Z0-9_-]{4,48})$/.exec(data);
  if (!match) {
    return null;
  }
  return {
    decision: match[1] === 'a' ? 'allow_once' : 'reject',
    approvalId: match[2],
  };
}

export function parseUiCallbackData(data) {
  if (typeof data !== 'string' || data.length > 64) {
    return null;
  }
  const exactActions = new Set([
    'ui:workspaces',
    'ui:status',
    'ui:sessions',
    'ui:new',
    'ui:help',
    'ui:pair_help',
  ]);
  if (exactActions.has(data)) {
    return { action: data.slice(3) };
  }
  const match = /^ui:(ws|res|st|can|sum|out):([a-zA-Z0-9._-]{1,56})$/.exec(
    data,
  );
  if (!match) {
    return null;
  }
  return {
    action: match[1],
    target: match[2],
  };
}
