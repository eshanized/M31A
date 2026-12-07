import { db } from 'sdk';
import { eq } from 'sdk/db';
import {
  getPairedRecord,
  reply,
  runCancelAction,
  runNewSessionAction,
  runResultAction,
  runResumeSessionAction,
  runSelectWorkspaceAction,
  runSessionsListAction,
  runStatusAction,
  runSummaryAction,
  runWorkspacesAction,
  submitTaskFlow,
} from '../lib/actions.js';
import {
  formatHelpText,
  formatWelcomeText,
  parseTelegramCommand,
} from '../lib/commands.js';
import { callGateway } from '../lib/gateway.js';
import {
  claimUpdate,
  completeUpdateClaim,
  failUpdateClaim,
  maybeRunRetentionCleanup,
} from '../lib/updates.js';
import { pairedUsers, taskRefs } from '../schema.js';

export default async function handleMessage(message, ctx) {
  if (!message || !message.chat || !message.from) {
    return;
  }

  const chatId = message.chat.id;
  const userId = message.from.id;
  const updateId = ctx?.update?.update_id;

  // Reject bots and non-private chats (groups/channels are excluded in this release).
  if (message.from.is_bot) {
    return;
  }
  if (message.chat.type !== 'private') {
    await reply(
      chatId,
      'M31A Remote Assistant only operates in private chats with an authorized developer.',
    );
    return;
  }

  const parsed = parseTelegramCommand(message.text);
  const kind =
    parsed.type === 'empty'
      ? 'empty'
      : parsed.type === 'text'
        ? 'task_text'
        : parsed.command;

  const claim = await claimUpdate(updateId, userId, kind);
  if (!claim.claimed) {
    return;
  }

  try {
    if (parsed.type === 'empty') {
      await reply(
        chatId,
        'Send a text prompt or command. Use /help to view supported commands.',
      );
      await completeUpdateClaim(updateId, claim.claimToken, 'empty');
      await maybeRunRetentionCleanup();
      return;
    }

    const paired = await getPairedRecord(userId);

    if (parsed.type === 'text') {
      if (!paired || paired.chatId !== chatId) {
        await reply(
          chatId,
          'Your Telegram account is not paired. Run `m31a remote pair` on your workstation and send `/pair <code>`.',
        );
        await completeUpdateClaim(updateId, claim.claimToken, 'unpaired_text');
        await maybeRunRetentionCleanup();
        return;
      }
      await submitTaskFlow({
        userId,
        chatId,
        updateId,
        paired,
        prompt: parsed.text,
      });
      await completeUpdateClaim(updateId, claim.claimToken, 'task_text');
      await maybeRunRetentionCleanup();
      return;
    }

    const { command, argsText, args } = parsed;

    switch (command) {
      case '/start': {
        await reply(
          chatId,
          formatWelcomeText(
            Boolean(paired && paired.chatId === chatId),
            paired?.selectedWorkspaceId,
          ),
        );
        await completeUpdateClaim(updateId, claim.claimToken, '/start');
        await maybeRunRetentionCleanup();
        return;
      }

      case '/help': {
        await reply(chatId, formatHelpText());
        await completeUpdateClaim(updateId, claim.claimToken, '/help');
        await maybeRunRetentionCleanup();
        return;
      }

      case '/pair': {
        let gatewayUrlOverride;
        let gatewaySecretOverride;
        let code;
        if (args.length === 3 && args[0].startsWith('https://')) {
          gatewayUrlOverride = args[0];
          gatewaySecretOverride = args[1];
          code = args[2];
        } else {
          code = args[0];
        }
        if (!code) {
          await reply(
            chatId,
            'Usage: /pair <code> (or /pair <https://gateway-url> <secret> <code>)\nRun `m31a remote pair` on your workstation to generate a one-time pairing code.',
          );
          await completeUpdateClaim(updateId, claim.claimToken, '/pair:usage');
          await maybeRunRetentionCleanup();
          return;
        }
        const label = [message.from.first_name, message.from.last_name]
          .filter(Boolean)
          .join(' ')
          .slice(0, 120);

        const res = await callGateway('POST', '/v1/pair', {
          ...(gatewayUrlOverride ? { gatewayUrl: gatewayUrlOverride } : {}),
          ...(gatewaySecretOverride
            ? { gatewaySecret: gatewaySecretOverride }
            : {}),
          idempotencyKey:
            updateId !== undefined ? `pair_${updateId}` : undefined,
          body: {
            telegramUserId: userId,
            chatId,
            updateId,
            code,
            ...(label ? { label } : {}),
          },
        });

        if (!res.ok) {
          await reply(chatId, `Pairing failed: ${res.error}`);
          await completeUpdateClaim(updateId, claim.claimToken, '/pair:failed');
          await maybeRunRetentionCleanup();
          return;
        }

        const now = Date.now();
        await db
          .insert(pairedUsers)
          .values({
            telegramUserId: userId,
            chatId,
            gatewayUrl: gatewayUrlOverride ?? paired?.gatewayUrl ?? null,
            gatewaySecret:
              gatewaySecretOverride ?? paired?.gatewaySecret ?? null,
            selectedWorkspaceId: paired?.selectedWorkspaceId ?? null,
            activeSessionId: paired?.activeSessionId ?? null,
            pairedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: pairedUsers.telegramUserId,
            set: {
              chatId,
              ...(gatewayUrlOverride ? { gatewayUrl: gatewayUrlOverride } : {}),
              ...(gatewaySecretOverride
                ? { gatewaySecret: gatewaySecretOverride }
                : {}),
              updatedAt: now,
            },
          })
          .run();

        await reply(
          chatId,
          [
            'Telegram account paired with M31A Remote Gateway.',
            '',
            `Authorized workspaces: ${res.data?.workspacesCount ?? 0}`,
            'Run /workspaces to view and select a workspace.',
          ].join('\n'),
        );
        await completeUpdateClaim(updateId, claim.claimToken, '/pair:ok');
        await maybeRunRetentionCleanup();
        return;
      }

      default:
        break;
    }

    // All remaining commands require a paired user in the bound private chat.
    if (!paired || paired.chatId !== chatId) {
      await reply(
        chatId,
        'Unauthorized: your Telegram account is not paired.\nRun `m31a remote pair` locally and send `/pair <code>`.',
      );
      await completeUpdateClaim(updateId, claim.claimToken, 'unauthorized_cmd');
      await maybeRunRetentionCleanup();
      return;
    }

    switch (command) {
      case '/workspaces': {
        await runWorkspacesAction({ userId, chatId, paired });
        break;
      }

      case '/use': {
        await runSelectWorkspaceAction({
          userId,
          chatId,
          paired,
          targetId: args[0],
        });
        break;
      }

      case '/task': {
        if (!argsText) {
          await reply(chatId, 'Usage: /task <prompt>');
        } else {
          await submitTaskFlow({
            userId,
            chatId,
            updateId,
            paired,
            prompt: argsText,
          });
        }
        break;
      }

      case '/new': {
        await runNewSessionAction({ userId, chatId, updateId, paired });
        break;
      }

      case '/sessions': {
        await runSessionsListAction({ userId, chatId, paired });
        break;
      }

      case '/resume': {
        await runResumeSessionAction({
          userId,
          chatId,
          updateId,
          paired,
          sessionId: args[0],
        });
        break;
      }

      case '/status': {
        await runStatusAction({
          userId,
          chatId,
          paired,
          targetTaskId: args[0],
        });
        break;
      }

      case '/summary': {
        await runSummaryAction({
          userId,
          chatId,
          paired,
          targetId: args[0] || 'latest',
        });
        break;
      }

      case '/result': {
        await runResultAction({
          userId,
          chatId,
          paired,
          targetId: args[0] || 'latest',
        });
        break;
      }

      case '/cancel': {
        await runCancelAction({
          userId,
          chatId,
          updateId,
          paired,
          targetId: args[0] || 'active',
        });
        break;
      }

      case '/disconnect': {
        const res = await callGateway('POST', '/v1/disconnect', {
          ...(paired.gatewayUrl ? { gatewayUrl: paired.gatewayUrl } : {}),
          ...(paired.gatewaySecret
            ? { gatewaySecret: paired.gatewaySecret }
            : {}),
          body: {
            telegramUserId: userId,
            chatId,
            updateId,
          },
        });
        await db
          .delete(pairedUsers)
          .where(eq(pairedUsers.telegramUserId, userId))
          .run();
        await db
          .delete(taskRefs)
          .where(eq(taskRefs.telegramUserId, userId))
          .run();

        if (!res.ok) {
          await reply(
            chatId,
            `Cleared local Telegram pairing, but gateway revocation returned: ${res.error}. You can also run \`m31a remote pair --revoke\` locally.`,
          );
        } else {
          await reply(
            chatId,
            'Disconnected. Your Telegram pairing has been revoked on both Telegram and the M31A Remote Gateway.',
          );
        }
        break;
      }

      default: {
        await reply(
          chatId,
          `Unknown command "${command}". Send /help to list supported commands.`,
        );
        break;
      }
    }

    await completeUpdateClaim(updateId, claim.claimToken, command);
    await maybeRunRetentionCleanup();
  } catch (err) {
    await failUpdateClaim(
      updateId,
      claim.claimToken,
      err instanceof Error ? err.message : String(err),
    ).catch(() => undefined);
    throw err;
  }
}
