// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { openNewIssue } from './overlays.js';
import { S, SNAPSHOT_KEY, queryClient, type Item } from './store.js';

// The «+» opened over an issue or a pull request of the same repo says where
// the new issue comes from (#1086). Invented repos and items.
const REPO = 'northwind/shoppingcart';
const issue = { id: `${REPO}#27`, repo: REPO, number: 27, kind: 'issue', title: 'Puntos por compra', status: 'open', runs: 0 } as unknown as Item;
const pr = { id: `${REPO}#31`, repo: REPO, number: 31, kind: 'pr', title: 'Canje de puntos', status: 'open', runs: 0 } as unknown as Item;

beforeEach(() => {
  queryClient.setQueryData<Snapshot>(SNAPSHOT_KEY, { items: [issue, pr], previews: [] } as unknown as Snapshot);
  S.extra = {};
  S.sel = null;
  S.newIssue = null;
});

describe('openNewIssue', () => {
  it('starts the description with the issue it was opened from', () => {
    S.sel = issue.id;

    openNewIssue(REPO);

    expect(S.newIssue?.body).toBe('Sale de #27.\n\n');
  });

  it('starts it with the pull request it was opened from', () => {
    S.sel = pr.id;

    openNewIssue(REPO);

    expect(S.newIssue?.body).toBe('Sale de #31.\n\n');
  });

  it("leaves it empty over another repo's item, or with nothing open", () => {
    S.sel = issue.id;

    openNewIssue('contoso/contoso');
    const other = S.newIssue?.body;
    S.sel = null;
    openNewIssue(REPO);

    expect(other).toBe('');
    expect(S.newIssue?.body).toBe('');
  });

  it('keeps the text a review thread starts it with', () => {
    S.sel = pr.id;

    openNewIssue(REPO, { body: 'El total no suma el envío.' });

    expect(S.newIssue?.body).toBe('El total no suma el envío.');
  });
});
