import { useState } from 'react';
import { ApiError, client, type ItemDetail, ok } from '@apps/dashboard/src/api.js';
import { reread, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';

type Unsure = NonNullable<ItemDetail['unsurePrs']>;

// A pull request that names several issues (#1292): nothing tells which one
// it's of, so the page of each asks, until someone says it.
export function UnsureNotice({ item, prs, can }: { item: { id: string; repo: string }; prs: Unsure; can: boolean }) {
  const shell = useShell();
  const w = useWords()(item.repo);
  const [busy, setBusy] = useState(false);

  async function claim(pr: Unsure[number]) {
    setBusy(true);
    try {
      await ok(client.api.imports.claim.$post({ json: { item: item.id, repo: pr.repo, pr: pr.number } }));
      shell.toast(`${w.change.ref(pr.number)} quedó vinculado a este ${w.issue.one}.`);
      await reread(item.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo vincular: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return prs.map((pr) => (
    <div key={`${pr.repo}#${pr.number}`} className="blockbar" role="status">
      <div className="why">
        <b>
          No se sabe de cuál {w.issue.one} es{' '}
          <a href={pr.url} target="_blank" rel="noopener">
            {w.change.ref(pr.number)}
          </a>
          .
        </b>{' '}
        {pr.title}: nombra a {pr.issues.map(shortKey).join(', ')}.
      </div>
      {can && (
        <button className="btn-s primary" disabled={busy} onClick={() => void claim(pr)}>
          Es de este
        </button>
      )}
    </div>
  ));
}
