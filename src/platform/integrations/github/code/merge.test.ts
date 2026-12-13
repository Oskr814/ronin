import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import type { GithubCode } from '../code.js';
import { ANA, BOT, RecordedGithub, REPO, restPull } from './recorded.js';

// Merging a pull request (#970, code/merge.ts), against GitHub's recorded
// answers: with whose token, and what a blocked one does.

const ref = { connectionId: 'conn-github', kind: 'change', id: `${REPO}#7` };
const PULL = `/repos/${REPO}/pulls/7`;

let gh: RecordedGithub;
let code: GithubCode;

beforeEach(() => {
  gh = new RecordedGithub();
  code = gh.code();
  vi.stubGlobal('fetch', gh.fetch);
});

// Every recorded answer was asked for.
afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

describe('merge', () => {
  it('con null mergea con el token de la conexión', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7, { mergeable_state: 'clean' }) }).on(`PUT ${PULL}/merge`, { body: { merged: true } });

    await code.merge(ref, null);

    expect(gh.sent.map((s) => [s.request, s.token])).toEqual([
      [`GET ${PULL}`, 'token-de-la-app'],
      [`PUT ${PULL}/merge`, 'token-de-la-app'],
    ]);
    expect(gh.one(`PUT ${PULL}/merge`).body).toEqual({ merge_method: 'merge' });
  });

  it('a nombre de una persona mergea con su token, con el head que aprobó', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7, { mergeable_state: 'clean' }) }).on(`PUT ${PULL}/merge`, { body: { merged: true } });

    await code.merge(ref, ANA, { expectedHeadSha: 'a'.repeat(40) });

    expect(gh.sent.map((s) => s.token)).toEqual(['token-de-ana', 'token-de-ana']);
    expect(gh.one(`PUT ${PULL}/merge`).body).toEqual({ merge_method: 'merge', sha: 'a'.repeat(40) });
  });

  it('bloqueado por las reglas de la rama, dice conflict y no lo intenta', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7, { mergeable_state: 'blocked' }) });

    const error = await expectIntegrationError(code.merge(ref, null), 'conflict');

    expect(error.message).toContain('reglas de la rama main');
    expect(gh.requests()).toEqual([`GET ${PULL}`]);
  });

  it('con overrideRules mergea uno bloqueado, como gh pr merge --admin', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7, { mergeable_state: 'blocked' }) }).on(`PUT ${PULL}/merge`, { body: { merged: true } });

    await code.merge(ref, null, { overrideRules: true });

    expect(gh.requests()).toEqual([`GET ${PULL}`, `PUT ${PULL}/merge`]);
  });

  it('uno ya mergeado no hace nada', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7, { state: 'closed', merged: true }) });

    await code.merge(ref, null);

    expect(gh.requests()).toEqual([`GET ${PULL}`]);
  });

  it('la cuenta de la conexión como persona dice forbidden sin llamar a GitHub', async () => {
    await expectIntegrationError(code.merge(ref, BOT), 'forbidden');

    expect(gh.requests()).toEqual([]);
  });

  it('GitHub dice 405 si no se puede mergear: conflict', async () => {
    gh.on(`GET ${PULL}`, { body: restPull(7) }).on(`PUT ${PULL}/merge`, { status: 405, body: { message: 'Pull Request is not mergeable' } });

    await expectIntegrationError(code.merge(ref, null), 'conflict');
  });
});

describe('changeRef', () => {
  it('es owner/repo#N de la conexión', () => {
    const built = code.changeRef({ repo: REPO }, 7);

    expect(built).toEqual(ref);
  });
});
