// The errors every integration throws, whatever the role (#501, §4). The
// core decides with the code alone, without knowing the integration:
// retryable ones go back to the outbox with the same key (§7), the rest
// become a block with their reason.
export type IntegrationErrorCode =
  // The thing isn't there (deleted, or the connection can't see it).
  | 'not_found'
  // It can't be done as things are now: a change that isn't mergeable, a
  // head that moved, a branch that already has another change.
  | 'conflict'
  // The credential doesn't work: expired, revoked, or there's none for the
  // person a write goes as. Someone has to reconnect.
  | 'unauthorized'
  // The credential works but may not do this, like merging as ronin itself.
  | 'forbidden'
  // Too many calls: it works again at resetAt.
  | 'rate_limited'
  // A plan's quota ran out (an agent's subscription, #508): unlike a rate
  // limit, it can take hours, so the work waits blocked until resetAt.
  | 'quota_exhausted'
  // The connection doesn't have the capability this needs.
  | 'unsupported'
  // The tracker has no way from the current state to the one asked
  // (JIRA's transitions): the core turns it into a block.
  | 'no_transition'
  // The request itself is wrong: a branch that doesn't exist, a cursor it
  // didn't give.
  | 'invalid'
  // Network, a 5xx, a timeout: trying again later may work.
  | 'transient';

const RETRYABLE: ReadonlySet<IntegrationErrorCode> = new Set(['rate_limited', 'transient']);

export class IntegrationError extends Error {
  readonly code: IntegrationErrorCode;
  // When it can work again, if the integration says (rate_limited, quota_exhausted).
  readonly resetAt: Date | null;

  constructor(code: IntegrationErrorCode, message: string, opts: { resetAt?: Date | null; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = 'IntegrationError';
    this.code = code;
    this.resetAt = opts.resetAt ?? null;
  }

  // Whether the outbox retries it with the same key; if not, it's a block.
  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

export function isIntegrationError(e: unknown, code?: IntegrationErrorCode): e is IntegrationError {
  return e instanceof IntegrationError && (code === undefined || e.code === code);
}
