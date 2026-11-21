import nodemailer from 'nodemailer';
import { config } from '../config/config.js';
import { log } from '../logger.js';
import { recipientsFor } from './notifications.js';
import { recordBlock } from '../state/local-state.js';
import { recordBlockEvent } from './block-log.js';

const BLOCK_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

// The issue or PR a block is about, from its URL. A release (an entry in
// Novedades that couldn't be written) has none: it gets no label, so the dashboard has nothing
// to show it on.
export function blockedItemNumber(url: string): number | null {
  const match = url.match(/\/(?:issues|pull)\/(\d+)(?:[/?#]|$)/);
  return match ? Number(match[1]) : null;
}

// What the block is kept under (local state): a GitHub issue's or PR's
// number, or the key of another tracker's work, in its URL
// (linear.app/…/issue/ENG-12/…, …/browse/ENG-12): it has no number.
export function blockedItemKey(url: string): string | null {
  const number = blockedItemNumber(url);
  if (number !== null) return String(number);
  return /\/([A-Z][A-Z0-9_]*-\d+)(?:[/?#]|$)/.exec(url)?.[1] ?? null;
}

export interface BlockerNotification {
  issueUrl: string;
  prUrl?: string;
  reason: string;
  excerpt?: string;
}

function transport() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: config.gmailUser, pass: config.gmailAppPassword },
  });
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  // To the team rather than to a person of the portal (for a request's activity).
  team?: boolean;
}

// Any other email ronin sends (the request portal's, #114), from the same
// account as the blockers. Unlike notifyBlocker it throws: the caller says
// whether the email went out.
export async function sendMail(mail: Mail, fromName = 'ronin'): Promise<void> {
  if (!config.gmailUser) throw new Error('no hay correo configurado (GMAIL_USER)');

  await transport().sendMail({ from: `"${fromName}" <${config.gmailUser}>`, ...mail });
}

// Fires only for the cases enumerated in docs/BLOCKING.md — waiting-for-review
// and transient quota backoff must never reach this function.
//
// Never throws: the reason is already logged below before the network call,
// so a caller's own escalation bookkeeping (attempt counters, the
// ronin:blocked label) still runs even if Gmail itself is unreachable.
// Discovered live: an earlier version let a transport failure here escape
// call sites that have no safety net of their own (discoverAssignedSpecs/
// discoverAssignedIssues in tick.ts, which run outside runIssueStep) —
// aborting the entire tick over a failed *notification about* an unrelated
// failure, instead of just failing to send one email.
// The repo is the one in the issue's URL; recipientsFor never fails a send:
// whatever goes wrong reading the team, NOTIFY_TO gets it.
async function blockerRecipients(issueUrl: string): Promise<string> {
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(issueUrl)?.[1];
  if (!repo) return config.notifyTo;
  return recipientsFor(repo, undefined, 'bloqueo').catch(() => config.notifyTo);
}

export async function notifyBlocker(notification: BlockerNotification): Promise<void> {
  // Logged here, not at each call site, so every blocker — present and
  // future — lands in the tick log, not only in an email a human may not
  // check right away.
  log.error(
    `blocked: ${notification.reason}`,
    notification.prUrl ? { issueUrl: notification.issueUrl, prUrl: notification.prUrl } : { issueUrl: notification.issueUrl },
  );

  // Kept in the local state for the dashboard (#65), before
  // the email: a failed send must not lose it. Never throws either.
  const itemKey = blockedItemKey(notification.issueUrl);
  if (itemKey !== null) {
    await recordBlock(
      itemKey,
      {
        reason: notification.reason,
        url: notification.issueUrl,
        ...(notification.prUrl ? { prUrl: notification.prUrl } : {}),
        ...(notification.excerpt ? { excerpt: notification.excerpt } : {}),
        at: new Date().toISOString(),
      },
      BLOCK_MAX_AGE_MS,
    ).catch((error) => log.error('notifyBlocker: no se pudo guardar el motivo en el estado local', error));
    // And in the record Métricas reads (#222), which doesn't forget it.
    const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(notification.issueUrl)?.[1];
    const itemNumber = blockedItemNumber(notification.issueUrl);
    if (repo && itemNumber !== null) {
      await recordBlockEvent({ repo, item: itemNumber, reason: notification.reason, at: new Date().toISOString() }).catch((error) =>
        log.error('notifyBlocker: no se pudo guardar el bloqueo para las métricas', error),
      );
    }
  }

  const lines = [
    `Motivo: ${notification.reason}`,
    `Issue: ${notification.issueUrl}`,
    notification.prUrl ? `Pull request: ${notification.prUrl}` : null,
    notification.excerpt ? `\n${notification.excerpt}` : null,
  ].filter((line): line is string => line !== null);

  // Personal mode without email (#503): the dashboard shows the block.
  if (!config.gmailUser) return;

  try {
    await transport().sendMail({
      from: config.gmailUser,
      // Who of the team chose blockers for the repo, or NOTIFY_TO (#174).
      to: await blockerRecipients(notification.issueUrl),
      subject: `[ronin] Bloqueo: ${notification.reason}`,
      text: lines.join('\n'),
    });
  } catch (error) {
    log.error(`notifyBlocker: no se pudo enviar el email para "${notification.reason}"`, error);
  }
}
