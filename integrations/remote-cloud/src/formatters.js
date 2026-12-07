const MAX_TELEGRAM_TEXT = 3800;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function decodeBasicHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

export function stripHtmlFormatting(html) {
  return decodeBasicHtmlEntities(String(html ?? '').replace(/<[^>]+>/g, ''));
}

export function statusEmoji(status) {
  switch (status) {
    case 'succeeded':
      return '✅';
    case 'running':
      return '⚡';
    case 'queued':
    case 'accepted':
      return '⏳';
    case 'waiting_approval':
      return '🔐';
    case 'cancelled':
      return '🛑';
    case 'interrupted':
      return '⚠️';
    case 'failed':
      return '❌';
    default:
      return '•';
  }
}

function makeCallbackButton(text, callbackData) {
  if (
    typeof callbackData !== 'string' ||
    Buffer.byteLength(callbackData, 'utf8') > 64
  ) {
    return null;
  }
  return { text, callback_data: callbackData };
}

function compactRows(rows) {
  return rows.map((row) => row.filter(Boolean)).filter((row) => row.length > 0);
}

export function splitPlainChunks(text, chunkLimit = MAX_TELEGRAM_TEXT) {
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
      `${chunks[chunks.length - 1].slice(0, chunkLimit - 42)}\n\n[output truncated; inspect locally in M31A]`;
  }
  return chunks;
}

export function formatWelcomeMessage({
  isPaired,
  selectedWorkspaceId,
  gatewayId,
  activeSessionId,
  firstName,
}) {
  const greetingName = firstName ? `, ${escapeHtml(firstName)}` : '';
  if (!isPaired) {
    const html = [
      `<b>👋 Welcome${greetingName} to M31A Remote Assistant!</b>`,
      '',
      'Run tasks, inspect repositories, approve tools, and manage coding sessions on your local workstation — straight from Telegram.',
      '',
      '<b>🔗 Quick 2-step setup</b>',
      '1. Run <code>m31a remote connect</code> in your project directory.',
      '2. Tap the printed link or send <code>/pair &lt;gatewayId&gt;.&lt;code&gt;</code> here.',
      '',
      '<i>All code edits, shell commands, and model keys stay safely on your workstation.</i>',
    ].join('\n');

    return {
      text: html,
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: compactRows([
          [
            makeCallbackButton('🔗 How to Pair', 'ui:pair_help'),
            makeCallbackButton('📖 Commands', 'ui:help'),
          ],
        ]),
      },
    };
  }

  const wsBadge = selectedWorkspaceId
    ? `<code>${escapeHtml(selectedWorkspaceId)}</code>`
    : '<i>not selected — tap Workspaces</i>';
  const sessionBadge = activeSessionId
    ? `<code>${escapeHtml(activeSessionId)}</code>`
    : '<i>starts automatically on first prompt</i>';

  const html = [
    `<b>👋 Welcome back${greetingName} — M31A is ready!</b>`,
    '',
    `<b>🔌 Gateway:</b> <code>${escapeHtml(gatewayId)}</code> <i>(connected)</i>`,
    `<b>📁 Workspace:</b> ${wsBadge}`,
    `<b>💬 Active Session:</b> ${sessionBadge}`,
    '',
    '💡 <i>Send any plain message to ask M31A to work in this workspace, or pick a quick action below:</i>',
  ].join('\n');

  return {
    text: html,
    parseMode: 'HTML',
    replyMarkup: {
      inline_keyboard: compactRows([
        [
          makeCallbackButton('📁 Workspaces', 'ui:workspaces'),
          makeCallbackButton('📊 Status', 'ui:status'),
        ],
        [
          makeCallbackButton('💬 Sessions', 'ui:sessions'),
          makeCallbackButton('✨ New Session', 'ui:new'),
        ],
        [makeCallbackButton('📖 Commands & Tips', 'ui:help')],
      ]),
    },
  };
}

export function formatPairSuccessMessage({
  gatewayId,
  selectedWorkspaceId,
  workspaces = [],
}) {
  const lines = [
    '<b>🎉 Workstation Paired Successfully!</b>',
    '',
    `<b>🔌 Gateway ID:</b> <code>${escapeHtml(gatewayId)}</code>`,
  ];

  const rows = [];
  if (selectedWorkspaceId) {
    lines.push(
      `<b>📁 Active Workspace:</b> <code>${escapeHtml(selectedWorkspaceId)}</code> <i>(auto-selected)</i>`,
      '',
      'You are ready to go! Send any development prompt directly or tap a button below.',
    );
    rows.push(
      [
        makeCallbackButton('📊 Status', 'ui:status'),
        makeCallbackButton('📁 Workspaces', 'ui:workspaces'),
      ],
      [
        makeCallbackButton('✨ New Session', 'ui:new'),
        makeCallbackButton('📖 Commands', 'ui:help'),
      ],
    );
  } else {
    lines.push(
      `<b>📁 Authorized Workspaces:</b> ${workspaces.length}`,
      '',
      workspaces.length > 0
        ? 'Select a workspace below to start working:'
        : 'Add a workspace locally with <code>m31a remote workspaces add &lt;path&gt;</code>, then tap Refresh.',
    );
    for (const ws of workspaces.slice(0, 6)) {
      rows.push([
        makeCallbackButton(`📂 Use ${ws.id} (${ws.name})`, `ui:ws:${ws.id}`),
      ]);
    }
    rows.push([
      makeCallbackButton('📁 Refresh Workspaces', 'ui:workspaces'),
      makeCallbackButton('📖 Commands', 'ui:help'),
    ]);
  }

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatNotPairedMessage() {
  return {
    text: [
      '<b>🔒 Workstation Not Paired Yet</b>',
      '',
      'Your Telegram account is not linked to an active M31A workstation.',
      '',
      '<b>How to connect:</b>',
      '1. Run <code>m31a remote connect</code> in your project directory.',
      '2. Click the generated <code>https://t.me/...</code> link or send <code>/pair &lt;gatewayId&gt;.&lt;code&gt;</code>.',
    ].join('\n'),
    parseMode: 'HTML',
    replyMarkup: {
      inline_keyboard: compactRows([
        [
          makeCallbackButton('🔗 Pairing Guide', 'ui:pair_help'),
          makeCallbackButton('📖 Commands', 'ui:help'),
        ],
      ]),
    },
  };
}

export function formatPairGuideMessage() {
  return {
    text: [
      '<b>🔗 Pairing Guide</b>',
      '',
      'Run one of these on your workstation:',
      '• <b>Relay mode:</b> <code>m31a remote connect</code>',
      '• <b>Serverless mode:</b> <code>m31a remote pair</code>',
      '',
      'Then paste the output command here:',
      '<code>/pair &lt;gatewayId&gt;.&lt;code&gt;</code>',
    ].join('\n'),
    parseMode: 'HTML',
    replyMarkup: {
      inline_keyboard: compactRows([
        [makeCallbackButton('📖 Commands', 'ui:help')],
      ]),
    },
  };
}

export function formatHelpMessage({ isPaired }) {
  const html = [
    '<b>📖 M31A Remote Assistant — Command Guide</b>',
    '',
    '<b>🔌 Connection</b>',
    '/start — Dashboard &amp; quick action buttons',
    '/pair <code>&lt;gwId&gt;.&lt;code&gt;</code> — Link your local workstation',
    '/disconnect — Unlink your Telegram account',
    '',
    '<b>📁 Workspaces &amp; Sessions</b>',
    '/workspaces — List &amp; switch authorized workspaces',
    '/use <code>&lt;workspace&gt;</code> — Select active workspace',
    '/sessions — List &amp; resume saved sessions',
    '/new <code>[title]</code> — Start a fresh conversation',
    '/resume <code>&lt;id&gt;</code> — Continue a previous session',
    '',
    '<b>⚡ Tasks &amp; Control</b>',
    '/task <code>&lt;prompt&gt;</code> — Submit a coding task to M31A',
    '/status <code>[id]</code> — Live gateway &amp; task status',
    '/summary <code>[id]</code> — Concise summary of a task',
    '/result <code>[id]</code> — Full final output of a task',
    '/cancel <code>[id]</code> — Stop a running or queued task',
    '',
    '💡 <i>Tip: Once paired, any normal text message is sent straight to M31A in your active workspace!</i>',
  ].join('\n');

  const rows = isPaired
    ? [
        [
          makeCallbackButton('📁 Workspaces', 'ui:workspaces'),
          makeCallbackButton('📊 Status', 'ui:status'),
        ],
        [
          makeCallbackButton('💬 Sessions', 'ui:sessions'),
          makeCallbackButton('✨ New Session', 'ui:new'),
        ],
      ]
    : [[makeCallbackButton('🔗 Pairing Guide', 'ui:pair_help')]];

  return {
    text: html,
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatWorkspacesMessage(workspaces, selectedId) {
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    return {
      text: [
        '<b>📁 Authorized Workspaces</b>',
        '',
        'No workspaces are configured on your M31A workstation yet.',
        '',
        'Add one locally with:',
        '<code>m31a remote workspaces add &lt;path&gt;</code>',
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: compactRows([
          [
            makeCallbackButton('🔄 Refresh', 'ui:workspaces'),
            makeCallbackButton('📊 Status', 'ui:status'),
          ],
        ]),
      },
    };
  }

  const lines = ['<b>📁 Available Workspaces</b>', ''];
  const wsButtons = [];

  workspaces.forEach((ws, index) => {
    const isSelected =
      selectedId && ws.id.toLowerCase() === selectedId.toLowerCase();
    const badge = isSelected ? ' ✅ <i>(selected)</i>' : '';
    lines.push(
      `${index + 1}. <b>${escapeHtml(ws.id)}</b>${badge}`,
      `   ${escapeHtml(ws.name)} — <code>${escapeHtml(ws.displayPath)}</code>`,
    );
    const btn = makeCallbackButton(
      isSelected ? `✅ ${ws.id} (active)` : `📂 Select ${ws.id}`,
      `ui:ws:${ws.id}`,
    );
    if (btn) {
      wsButtons.push(btn);
    }
  });

  lines.push(
    '',
    '<i>Tap a workspace button below or send /use &lt;id&gt;.</i>',
  );

  const rows = [];
  for (let i = 0; i < wsButtons.length && i < 8; i += 2) {
    rows.push(wsButtons.slice(i, i + 2));
  }
  rows.push([
    makeCallbackButton('📊 Status', 'ui:status'),
    makeCallbackButton('✨ New Session', 'ui:new'),
  ]);

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatSessionsMessage(sessions, activeSessionId) {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return {
      text: [
        '<b>💬 Remote M31A Sessions</b>',
        '',
        'No remote sessions yet. Send any prompt or tap <b>New Session</b> below to begin.',
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: compactRows([
          [
            makeCallbackButton('✨ New Session', 'ui:new'),
            makeCallbackButton('📊 Status', 'ui:status'),
          ],
        ]),
      },
    };
  }

  const lines = ['<b>💬 Remote M31A Sessions</b>', ''];
  const rows = [];

  for (const sess of sessions.slice(0, 8)) {
    const isActive = activeSessionId === sess.sessionId;
    const activeBadge = isActive ? ' ✅ <i>(active)</i>' : '';
    const shortId =
      sess.sessionId.length > 14
        ? `${sess.sessionId.slice(0, 8)}…`
        : sess.sessionId;
    const titlePart = sess.title ? ` — ${escapeHtml(sess.title)}` : '';
    const runningPart = sess.currentTaskId
      ? ` ⚡ running <code>${escapeHtml(sess.currentTaskId)}</code>`
      : '';
    lines.push(
      `• <code>${escapeHtml(sess.sessionId)}</code>${activeBadge}`,
      `  📁 ${escapeHtml(sess.workspaceId)}${titlePart}${runningPart}`,
    );
    const btn = makeCallbackButton(
      isActive
        ? `✅ Active ${shortId} (${sess.workspaceId})`
        : `▶️ Resume ${shortId} (${sess.workspaceId})`,
      `ui:res:${sess.sessionId}`,
    );
    if (btn && rows.length < 6) {
      rows.push([btn]);
    }
  }

  lines.push('', '<i>Tap a session to resume or start a fresh one:</i>');
  rows.push([
    makeCallbackButton('✨ New Session', 'ui:new'),
    makeCallbackButton('🔄 Refresh', 'ui:sessions'),
  ]);

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatStatusMessage({
  gatewayId,
  gateway,
  paired,
  tasks = [],
}) {
  const acpState = gateway?.acpConnected ? '🟢 connected' : '🟡 standby';
  const activeCount = gateway?.activeTasks ?? 0;
  const queuedCount = gateway?.queuedTasks ?? 0;

  const lines = [
    '<b>📊 M31A Remote Gateway Status</b>',
    '',
    `<b>🔌 Gateway:</b> <code>${escapeHtml(gatewayId)}</code>`,
    `<b>🧠 ACP Runtime:</b> ${acpState}`,
    `<b>⚡ Tasks:</b> ${activeCount} running, ${queuedCount} queued`,
    `<b>📁 Workspace:</b> <code>${escapeHtml(paired.selectedWorkspaceId ?? '(none)')}</code>`,
    `<b>💬 Active Session:</b> <code>${escapeHtml(paired.activeSessionId ?? '(none)')}</code>`,
  ];

  const hasActive =
    activeCount > 0 ||
    queuedCount > 0 ||
    tasks.some((t) =>
      ['running', 'queued', 'accepted', 'waiting_approval'].includes(t.status),
    );

  if (tasks.length > 0) {
    lines.push('', '<b>🕒 Recent Tasks</b>');
    for (const t of tasks.slice(0, 5)) {
      const icon = statusEmoji(t.status);
      const activity = t.lastActivity
        ? ` — <i>${escapeHtml(t.lastActivity)}</i>`
        : '';
      lines.push(
        `${icon} <code>${escapeHtml(t.taskId)}</code> [${escapeHtml(t.status)}] (${escapeHtml(t.workspaceId)})${activity}`,
      );
    }
  } else {
    lines.push('', '<i>No tasks run yet in this gateway session.</i>');
  }

  const rows = [
    [
      makeCallbackButton('🔄 Refresh', 'ui:status'),
      makeCallbackButton('📁 Workspaces', 'ui:workspaces'),
    ],
    [
      makeCallbackButton('💬 Sessions', 'ui:sessions'),
      makeCallbackButton('✨ New Session', 'ui:new'),
    ],
  ];

  if (hasActive) {
    rows.push([makeCallbackButton('🛑 Cancel Active Task', 'ui:can:active')]);
  } else if (tasks.length > 0) {
    rows.push([
      makeCallbackButton('📝 Latest Summary', 'ui:sum:latest'),
      makeCallbackButton('📄 Latest Output', 'ui:out:latest'),
    ]);
  }

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatSingleTaskStatusMessage(task) {
  const icon = statusEmoji(task.status);
  const lines = [
    `<b>${icon} Task ${escapeHtml(task.taskId)}</b>`,
    '',
    `<b>Status:</b> ${escapeHtml(task.status)}`,
    `<b>📁 Workspace:</b> <code>${escapeHtml(task.workspaceId)}</code>`,
    `<b>💬 Session:</b> <code>${escapeHtml(task.sessionId)}</code>`,
  ];
  if (task.lastActivity) {
    lines.push(`<b>📌 Activity:</b> ${escapeHtml(task.lastActivity)}`);
  }
  if (task.error) {
    lines.push(`<b>❌ Error:</b> <code>${escapeHtml(task.error)}</code>`);
  }

  const isRunning = [
    'running',
    'queued',
    'accepted',
    'waiting_approval',
  ].includes(task.status);

  const rows = [];
  if (isRunning) {
    rows.push([
      makeCallbackButton('🔄 Refresh Status', `ui:st:${task.taskId}`),
      makeCallbackButton('🛑 Cancel Task', `ui:can:${task.taskId}`),
    ]);
  } else {
    rows.push([
      makeCallbackButton('📝 Summary', `ui:sum:${task.taskId}`),
      makeCallbackButton('📄 Full Output', `ui:out:${task.taskId}`),
    ]);
  }
  rows.push([makeCallbackButton('📊 Gateway Status', 'ui:status')]);

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatTaskAcceptedMessage({ task, paired }) {
  const taskId = task?.taskId ?? '(unknown)';
  const workspaceId = task?.workspaceId ?? paired.selectedWorkspaceId;
  const sessionId = task?.sessionId ?? paired.activeSessionId ?? '(new)';

  const lines = [
    '<b>🚀 Task Accepted</b>',
    '',
    `<b>📁 Workspace:</b> <code>${escapeHtml(workspaceId)}</code>`,
    `<b>🆔 Task ID:</b> <code>${escapeHtml(taskId)}</code>`,
    `<b>💬 Session:</b> <code>${escapeHtml(sessionId)}</code>`,
    '',
    '⚡ <i>M31A is working on your request. I will send updates here automatically.</i>',
  ];

  const rows = [];
  if (task?.taskId) {
    rows.push([
      makeCallbackButton('📊 Check Status', `ui:st:${task.taskId}`),
      makeCallbackButton('🛑 Cancel Task', `ui:can:${task.taskId}`),
    ]);
  } else {
    rows.push([makeCallbackButton('📊 Check Status', 'ui:status')]);
  }

  return {
    text: lines.join('\n'),
    parseMode: 'HTML',
    replyMarkup: { inline_keyboard: compactRows(rows) },
  };
}

export function formatSummaryMessage(data) {
  const icon = statusEmoji(data.status);
  const header = [
    `<b>📝 Summary — ${escapeHtml(data.taskId)}</b> (${icon} ${escapeHtml(data.status)})`,
    `<b>📁 Workspace:</b> <code>${escapeHtml(data.workspaceId ?? '(unknown)')}</code>`,
    '',
  ].join('\n');

  const safeSummary = escapeHtml(data.summary || 'No summary available yet.');
  const fullHtml = `${header}${safeSummary}`;

  const rows = [
    [
      makeCallbackButton('📄 Full Output', `ui:out:${data.taskId}`),
      makeCallbackButton('📊 Status', 'ui:status'),
    ],
  ];

  if (fullHtml.length <= MAX_TELEGRAM_TEXT) {
    return [
      {
        text: fullHtml,
        parseMode: 'HTML',
        replyMarkup: { inline_keyboard: compactRows(rows) },
      },
    ];
  }

  const plainBody = splitPlainChunks(
    `Summary (${data.taskId} — ${data.status}):\n\n${data.summary || 'No summary available yet.'}`,
  );
  return plainBody.map((chunk, idx) => ({
    text: chunk,
    ...(idx === plainBody.length - 1
      ? { replyMarkup: { inline_keyboard: compactRows(rows) } }
      : {}),
  }));
}

export function formatResultMessage(data) {
  const icon = statusEmoji(data.status);
  const body =
    data.finalResponse ||
    data.summary ||
    (data.error ? `Error: ${data.error}` : null) ||
    '(no response produced yet)';

  const header = [
    `<b>📄 Result — ${escapeHtml(data.taskId)}</b> (${icon} ${escapeHtml(data.status)})`,
    ...(data.workspaceId
      ? [`<b>📁 Workspace:</b> <code>${escapeHtml(data.workspaceId)}</code>`]
      : []),
    '',
  ].join('\n');

  const fullHtml = `${header}${escapeHtml(body)}`;
  const rows = [
    [
      makeCallbackButton('📝 Summary', `ui:sum:${data.taskId}`),
      makeCallbackButton('📊 Status', 'ui:status'),
    ],
    [
      makeCallbackButton('💬 Sessions', 'ui:sessions'),
      makeCallbackButton('✨ New Session', 'ui:new'),
    ],
  ];

  if (fullHtml.length <= MAX_TELEGRAM_TEXT) {
    return [
      {
        text: fullHtml,
        parseMode: 'HTML',
        replyMarkup: { inline_keyboard: compactRows(rows) },
      },
    ];
  }

  const plainChunks = splitPlainChunks(
    `Result (${data.taskId} — ${data.status}):\n\n${body}`,
  );
  return plainChunks.map((chunk, idx) => ({
    text: chunk,
    ...(idx === plainChunks.length - 1
      ? { replyMarkup: { inline_keyboard: compactRows(rows) } }
      : {}),
  }));
}
