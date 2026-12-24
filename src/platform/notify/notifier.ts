import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { config } from '../config/config.js';
import { log } from '../logger.js';
import { recipientsFor } from './notifications.js';
import { recordBlock } from '../state/local-state.js';
import type { BlockRecord } from '../state/local-state-types.js';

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

// Why ronin blocked, for Métricas to group the blocks by (#839): the
// planner's reasons (develop/planner/types.ts), an issue that needs
// information, and an exception it couldn't get past.
export type BlockCause =
  | 'empty_checklist'
  | 'orphan_task'
  | 'base_not_root'
  | 'review_not_converging'
  | 'checks_never_reported'
  | 'checks_failing'
  | 'same_failure'
  | 'not_converging'
  | 'needs_info'
  | 'exception';

export interface BlockerNotification {
  issueUrl: string;
  prUrl?: string;
  reason: string;
  cause?: BlockCause;
  excerpt?: string;
  checks?: BlockRecord['checks'];
  waitingFor?: BlockRecord['waitingFor'];
  questions?: BlockRecord['questions'];
  slice?: BlockRecord['slice'];
  // The item in the tablero, for the email to send there.
  dashboardUrl?: string;
}

function transport() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: config.gmailUser, pass: config.gmailAppPassword },
  });
}

// Whether ronin can send email: a mailbox directory (the demo, development)
// or a Gmail account.
export function mailEnabled(): boolean {
  return Boolean(config.mailDir || config.gmailUser);
}

let mailSeq = 0;

// With RONIN_MAIL_DIR the email is not sent: it is a file in that directory,
// <ISO>-<n>.json. The counter keeps two emails of the same millisecond apart.
async function dropInMailbox(dir: string, mail: { to: string; subject: string; text: string; html?: string }): Promise<void> {
  await mkdir(dir, { recursive: true });

  mailSeq += 1;
  const name = `${new Date().toISOString()}-${mailSeq}.json`;
  const { to, subject, text, html } = mail;

  await writeFile(join(dir, name), JSON.stringify({ to, subject, text, html }, null, 2));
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
  if (config.mailDir) return dropInMailbox(config.mailDir, mail);
  if (!config.gmailUser) throw new Error('no hay correo configurado (GMAIL_USER)');

  await transport().sendMail({ from: `"${fromName}" <${config.gmailUser}>`, ...mail });
}

// Fires only for the cases enumerated in docs/BLOCKING.md — waiting-for-review
// and transient quota backoff must never reach this function.
//
// Never throws: the reason is already logged below before the network call,
// so a caller's own escalation bookkeeping (attempt counters, the
// model's block) still runs even if Gmail itself is unreachable.
// Discovered live: an earlier version let a transport failure here escape
// call sites that have no safety net of their own (startApprovedSpecs/
// discoverDelegatedIssues in tick.ts, which run outside runIssueStep) —
// aborting the entire tick over a failed *notification about* an unrelated
// failure, instead of just failing to send one email.
// The owner/name of an issue's URL on GitHub's web: github.com's, or the
// installation's (RONIN_GITHUB_WEB_URL, the demo's simulator).
function repoOfIssueUrl(url: string): string | null {
  const base = ['https://github.com', config.githubWebUrl].find((web) => url.startsWith(`${web}/`));

  return base ? (/^([^/]+\/[^/]+)\//.exec(url.slice(base.length + 1))?.[1] ?? null) : null;
}

// The repo is the one in the issue's URL; recipientsFor never fails a send:
// whatever goes wrong reading the team, NOTIFY_TO gets it.
async function blockerRecipients(issueUrl: string): Promise<string> {
  const repo = repoOfIssueUrl(issueUrl);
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
        ...(notification.cause ? { cause: notification.cause } : {}),
        url: notification.issueUrl,
        ...(notification.prUrl ? { prUrl: notification.prUrl } : {}),
        ...(notification.excerpt ? { excerpt: notification.excerpt } : {}),
        ...(notification.checks?.length ? { checks: notification.checks } : {}),
        ...(notification.waitingFor ? { waitingFor: notification.waitingFor } : {}),
        ...(notification.questions?.length ? { questions: notification.questions } : {}),
        ...(notification.slice ? { slice: notification.slice } : {}),
        at: new Date().toISOString(),
      },
      BLOCK_MAX_AGE_MS,
    ).catch((error) => log.error('notifyBlocker: no se pudo guardar el motivo en el estado local', error));
  }

  const lines = blockerMailLines(notification);

  // Personal mode without email (#503): the dashboard shows the block.
  if (!mailEnabled()) return;

  try {
    const message = {
      // Who of the team chose blockers for the repo, or NOTIFY_TO (#174).
      to: await blockerRecipients(notification.issueUrl),
      subject: `[ronin] Bloqueo: ${notification.reason}`,
      text: lines.join('\n'),
    };

    if (config.mailDir) await dropInMailbox(config.mailDir, message);
    else await transport().sendMail({ from: config.gmailUser, ...message });
  } catch (error) {
    log.error(`notifyBlocker: no se pudo enviar el email para "${notification.reason}"`, error);
  }
}

// The email's text: the reason, where, and what's needed (#1189): the
// questions with their suggested answers, and the tablero, where it's
// answered.
export function blockerMailLines(notification: BlockerNotification): string[] {
  const { slice, questions = [], checks = [] } = notification;
  return [
    `Motivo: ${notification.reason}`,
    slice ? `Parte: ${slice.index + 1}, ${slice.title}` : null,
    `Issue: ${notification.issueUrl}`,
    notification.prUrl ? `Pull request: ${notification.prUrl}` : null,
    notification.excerpt ? `\n${notification.excerpt}` : null,
    checks.length ? `\nChecks que fallan:\n${checks.map((c) => `- ${c.name}${c.url ? `: ${c.url}` : ''}`).join('\n')}` : null,
    questions.length
      ? `\nPreguntas:\n${questions.map((q, i) => `${i + 1}. ${q.text}${q.options.length ? `\n   (${q.options.join(' · ')})` : ''}`).join('\n')}`
      : null,
    notification.dashboardUrl
      ? `\n${notification.waitingFor === 'task' ? 'Cuando esté hecho, márcalo en el tablero' : 'Se responde en el tablero'}: ${notification.dashboardUrl}`
      : null,
  ].filter((line): line is string => line !== null);
}
