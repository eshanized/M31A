import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { parseApprovalCallbackData } from '../lib/commands.js';
import { callGateway } from '../lib/gateway.js';
import { pairedUsers, processedUpdates } from '../schema.js';

async function answerCallback(callbackQueryId, text, showAlert = false) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: callbackQueryId,
      text,
      ...(showAlert ? { show_alert: true } : {}),
    });
  } catch {
    // Ignore Bot API answer failure if callback query already timed out.
  }
}

export default async function handleCallbackQuery(query, ctx) {
  if (!query || !query.id || !query.from) {
    return;
  }

  const userId = query.from.id;
  const message = query.message;
  const chat = message?.chat;
  const updateId = ctx?.update?.update_id;

  if (query.from.is_bot) {
    await answerCallback(query.id, 'Bots cannot approve operations.', true);
    return;
  }

  if (!chat || chat.type !== 'private') {
    await answerCallback(
      query.id,
      'Approvals are only permitted in private chats.',
      true,
    );
    return;
  }

  if (typeof updateId === 'number') {
    const seen = await db
      .select()
      .from(processedUpdates)
      .where(eq(processedUpdates.updateId, updateId))
      .get();
    if (seen) {
      await answerCallback(query.id, 'Already processed.');
      return;
    }
    try {
      await db
        .insert(processedUpdates)
        .values({
          updateId,
          telegramUserId: userId,
          kind: 'callback_query',
          createdAt: Date.now(),
        })
        .run();
    } catch {
      // Ignore concurrent insert race.
    }
  }

  const paired = await db
    .select()
    .from(pairedUsers)
    .where(eq(pairedUsers.telegramUserId, userId))
    .get();

  if (!paired || paired.chatId !== chat.id) {
    await answerCallback(
      query.id,
      'Unauthorized account. Pair via /pair <code> first.',
      true,
    );
    return;
  }

  const parsed = parseApprovalCallbackData(query.data);
  if (!parsed) {
    await answerCallback(query.id, 'Invalid approval payload.', true);
    return;
  }

  // Acknowledge the button tap promptly so Telegram stops the spinner.
  await answerCallback(
    query.id,
    parsed.decision === 'allow_once'
      ? 'Submitting approval...'
      : 'Submitting rejection...',
  );

  const res = await callGateway(
    'POST',
    `/v1/approvals/${encodeURIComponent(parsed.approvalId)}`,
    {
      gatewayUrl: paired.gatewayUrl ?? undefined,
      gatewaySecret: paired.gatewaySecret ?? undefined,
      idempotencyKey: updateId !== undefined ? `apr_${updateId}` : undefined,
      body: {
        telegramUserId: userId,
        chatId: chat.id,
        updateId,
        decision: parsed.decision,
      },
    },
  );

  const label = res.ok
    ? parsed.decision === 'allow_once'
      ? 'Allowed once'
      : 'Rejected'
    : `Failed: ${res.error}`;

  if (message?.message_id) {
    const baseText =
      typeof message.text === 'string' && message.text.trim()
        ? message.text.trim()
        : 'M31A Permission Request';
    try {
      await api.editMessageText({
        chat_id: chat.id,
        message_id: message.message_id,
        text: `${baseText}\n\nDecision: ${label}`.slice(0, 3900),
        reply_markup: { inline_keyboard: [] },
      });
    } catch {
      // Gateway notifier may have already edited the message.
    }
  }
}
