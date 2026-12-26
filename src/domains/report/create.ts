import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { formUrl, issueBody, RONIN_REPO } from './template.js';
import type { IssueDraft, ReportPlace } from './types.js';

// The issue in ronin's repository, as the person: with their GitHub account
// of Mis cuentas, or in GitHub's own form, filled in, when they have none or
// it isn't allowed there (a fine-grained token only writes in the
// repositories chosen for it).

const API = 'https://api.github.com';

export type Sent = { created: true; number: number; url: string } | { created: false; url: string; left: Array<'logs' | 'cause'>; refused: boolean };

export function cleanDraft(draft: IssueDraft): IssueDraft {
  const clean = (text: string) => maskCredentials(text).trim();

  return {
    title: clean(draft.title).replace(/\s+/g, ' '),
    what: clean(draft.what),
    steps: clean(draft.steps),
    cause: clean(draft.cause),
    logs: clean(draft.logs),
  };
}

export async function sendIssue(raw: IssueDraft, place: ReportPlace, token: string | null, fetcher: typeof fetch = fetch): Promise<Sent> {
  const draft = cleanDraft(raw);
  const byHand = (refused: boolean): Sent => ({ created: false, ...formUrl(draft, place), refused });
  if (!token) return byHand(false);

  const res = await fetcher(`${API}/repos/${RONIN_REPO}/issues`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    // Who can't label there has the label left out, without an error.
    body: JSON.stringify({ title: draft.title, body: issueBody(draft, place), labels: ['bug'] }),
    signal: AbortSignal.timeout(15_000),
  }).catch((error: Error) => {
    log.error('reporte de un error: GitHub no respondió', error);
    // It may have been created: sending it again could make another one.
    throw new DomainError('GitHub no respondió. Antes de volver a enviarlo, revisa en GitHub si el issue se creó.', { status: 502 });
  });
  if ([401, 403, 404].includes(res.status)) {
    log.info(`reporte de un error: GitHub no lo deja crear con la cuenta conectada (${res.status})`);

    return byHand(true);
  }
  if (!res.ok) throw new DomainError(`GitHub no creó el issue (${res.status}). Se puede volver a intentar.`, { status: 502 });

  const { number, html_url: url } = (await res.json()) as { number: number; html_url: string };

  return { created: true, number, url };
}
