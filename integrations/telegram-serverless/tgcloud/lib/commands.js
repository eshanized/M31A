const MAX_TELEGRAM_TEXT = 3900;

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
  // Strip optional @BotUsername suffix from slash commands.
  const command = head.split('@')[0];

  return {
    type: 'command',
    command,
    argsText: rest,
    args: rest ? rest.split(/\s+/) : [],
  };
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

export function formatWelcomeText(isPaired, selectedWorkspaceId) {
  const lines = [
    'M31A Remote Assistant',
    '',
    'Control your local M31A coding agent securely from Telegram.',
  ];
  if (!isPaired) {
    lines.push(
      '',
      'Account not paired yet:',
      '1. Run `m31a remote start` on your workstation.',
      '2. Run `m31a remote pair` to generate a one-time code.',
      '3. Send `/pair <code>` here in this private chat.',
    );
  } else {
    lines.push(
      '',
      `Pairing status: Connected`,
      `Selected workspace: ${selectedWorkspaceId || '(none — run /workspaces)'}`,
      '',
      'Send /help to see all commands.',
    );
  }
  return lines.join('\n');
}

export function formatHelpText() {
  return [
    'M31A Remote Assistant Commands',
    '',
    '/start — Connection status and setup steps',
    '/help — Show this help message',
    '/pair <code> — Pair your Telegram account with a one-time code',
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
    '/disconnect — Revoke your Telegram pairing',
    '',
    'Note: When paired and a workspace is selected, normal text messages are also submitted as /task prompts in your active M31A session.',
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
  if (typeof data !== 'string' || data.length === 0 || data.length > 64) {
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

const EXACT_UI_ACTIONS = new Set([
  'ui:status',
  'ui:new',
  'ui:sessions',
  'ui:workspaces',
  'ui:help',
  'ui:pair_help',
]);

export function parseUiCallbackData(data) {
  if (typeof data !== 'string' || data.length === 0 || data.length > 64) {
    return null;
  }
  if (EXACT_UI_ACTIONS.has(data)) {
    return { action: data.slice(3) };
  }
  const match =
    /^ui:(st|can|out|sum|res|ws):([a-zA-Z0-9][a-zA-Z0-9._-]{0,55})$/.exec(data);
  if (!match) {
    return null;
  }
  const target = match[2];
  if (target.includes('..')) {
    return null;
  }
  return {
    action: match[1],
    target,
  };
}
