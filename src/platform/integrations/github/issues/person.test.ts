import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { GithubClient } from '../client.js';
import { GithubIssues } from '../issues.js';
import { ANA, API, BOT, RecordedGithub, recordedIssues, REPO, restIssue } from '../code/recorded.js';

// What a person writes on GitHub Issues (#970, issues/person.ts), against
// GitHub's recorded answers: with whose token, and what goes in the request.

const ref = { connectionId: 'conn-github', kind: 'work', id: `${REPO}#12` };
const ISSUE = `/repos/${REPO}/issues/12`;

let gh: RecordedGithub;

beforeEach(() => {
  gh = new RecordedGithub();
  vi.stubGlobal('fetch', gh.fetch);
});

// Every recorded answer was asked for.
afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

describe('createAs', () => {
  it('crea el issue con el token de la persona, sin la marca de una clave', async () => {
    gh.on(`POST /repos/${REPO}/issues`, { status: 201, body: restIssue(13, { title: 'Exportar pedidos', body: 'Con su fecha.', user: { login: 'ana' } }) });

    const made = await recordedIssues().createAs({ title: 'Exportar pedidos', body: 'Con su fecha.', project: { repo: REPO }, labels: ['ronin'] }, ANA);

    expect(made).toMatchObject({ key: `${REPO}#13`, title: 'Exportar pedidos', status: 'open' });
    expect(gh.sent.map((s) => s.token)).toEqual(['token-de-ana']);
    expect(gh.one(`POST /repos/${REPO}/issues`).body).toEqual({ title: 'Exportar pedidos', body: 'Con su fecha.', labels: ['ronin'] });
  });

  it('con null, con el token de la conexión', async () => {
    gh.on(`POST /repos/${REPO}/issues`, { status: 201, body: restIssue(13) });

    await recordedIssues().createAs({ title: 'Uno', body: '', project: { repo: REPO } }, null);

    expect(gh.sent.map((s) => s.token)).toEqual(['token-de-la-app']);
  });

  it('en un repositorio que no es de la conexión, invalid sin escribir nada', async () => {
    const creating = recordedIssues().createAs({ title: 'Uno', body: '', project: { repo: 'contoso/contoso' } }, ANA);

    await expectIntegrationError(creating, 'invalid');
    expect(gh.sent).toEqual([]);
  });
});

describe('commentAs', () => {
  it('comenta con el token de la persona', async () => {
    gh.on(`POST ${ISSUE}/comments`, {
      status: 201,
      body: { id: 77, body: 'Lo reviso hoy.', html_url: `https://github.com/${REPO}/issues/12#issuecomment-77` },
    });

    const comment = await recordedIssues().commentAs(ref, 'Lo reviso hoy.', ANA);

    expect(comment).toEqual({ connectionId: 'conn-github', kind: 'comment', id: '77', url: `https://github.com/${REPO}/issues/12#issuecomment-77` });
    expect(gh.one(`POST ${ISSUE}/comments`)).toMatchObject({ token: 'token-de-ana', body: { body: 'Lo reviso hoy.' } });
  });

  it('sin los tokens de las personas, con el de la conexión', async () => {
    gh.on(`POST ${ISSUE}/comments`, { status: 201, body: { id: 78, body: 'Visto.', html_url: `https://github.com/${REPO}/issues/12#issuecomment-78` } });
    const issues = recordedIssues({ people: false });

    await issues.commentAs(ref, 'Visto.', ANA);

    expect(issues.capabilities.personWrites).toBe(false);
    expect(gh.sent.map((s) => s.token)).toEqual(['token-de-la-app']);
  });
});

describe('close', () => {
  it('cierra como no planeado con el token de la persona, como «Close as not planned»', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12) }).on(`PATCH ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'not_planned' }) });

    const closed = await recordedIssues().close(ref, 'not_planned', ANA);

    expect(closed).toBe(true);
    expect(gh.sent.map((s) => s.token)).toEqual(['token-de-ana', 'token-de-ana']);
    expect(gh.one(`PATCH ${ISSUE}`).body).toEqual({ state: 'closed', state_reason: 'not_planned' });
  });

  it('cierra como completado', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12) }).on(`PATCH ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'completed' }) });

    await recordedIssues().close(ref, 'completed', null);

    expect(gh.one(`PATCH ${ISSUE}`)).toMatchObject({ token: 'token-de-la-app', body: { state: 'closed', state_reason: 'completed' } });
  });

  it('ya cerrado, no escribe y dice false', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'completed' }) });

    const closed = await recordedIssues().close(ref, 'not_planned', ANA);

    expect(closed).toBe(false);
    expect(gh.requests()).toEqual([`GET ${ISSUE}`]);
  });

  it('un pull request no es un issue: not_found', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12, { pull_request: { url: `${API}/repos/${REPO}/pulls/12` } }) });

    await expectIntegrationError(recordedIssues().close(ref, 'completed', ANA), 'not_found');
  });

  it('GitHub no deja a la persona escribir: forbidden', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12) }).on(`PATCH ${ISSUE}`, { status: 403, body: { message: 'Resource not accessible by personal access token' } });

    await expectIntegrationError(recordedIssues().close(ref, 'completed', ANA), 'forbidden');
  });
});

it('sin una cuenta con la que escribir como la persona, unauthorized sin escribir nada', async () => {
  const issues = new GithubIssues({
    connectionId: 'conn-github',
    client: new GithubClient({ token: 'token-de-la-app', baseUrl: API }),
    profile: 'app',
    identity: BOT,
    repos: [REPO],
    clientFor: async () => {
      throw new IntegrationError('unauthorized', 'ana no tiene una cuenta conectada');
    },
  });

  await expectIntegrationError(issues.commentAs(ref, 'Hola', ANA), 'unauthorized');
  expect(gh.sent).toEqual([]);
});
