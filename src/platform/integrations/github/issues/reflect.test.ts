import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkState } from '@platform/db/schema.js';
import { RecordedGithub, recordedIssues, REPO, restIssue } from '../code/recorded.js';

// How GitHub Issues reflects a work's state (issues.ts, reflectState),
// against GitHub's recorded answers: it only closes, and never reopens an
// issue a person closed (#970: a ready reflection that went out seconds
// after a person closed the issue reopened it, and a fix-issue started).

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

const writes = () => gh.sent.filter((s) => !s.request.startsWith('GET ')).map((s) => s.request);

describe('reflectState', () => {
  it.each<WorkState>(['new', 'ready', 'in_progress', 'in_review'])('con %s, deja cerrado el issue que una persona cerró', async (state) => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'completed', closed_by: { login: 'ana' } }) });

    await recordedIssues().reflectState(ref, { state, blocked: false });

    expect(writes()).toEqual([]);
  });

  it('con un estado abierto, no escribe nada en un issue abierto', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12) });

    await recordedIssues().reflectState(ref, { state: 'in_progress', blocked: false });

    expect(writes()).toEqual([]);
  });

  it('cierra como completado al terminar, con el token de la conexión', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12) });
    gh.on(`PATCH ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'completed' }) });

    await recordedIssues().reflectState(ref, { state: 'done', blocked: false });

    expect(gh.one(`PATCH ${ISSUE}`)).toMatchObject({ body: { state: 'closed', state_reason: 'completed' }, token: 'token-de-la-app' });
  });

  it('descartado, cambia el motivo de uno cerrado como completado, sin reabrirlo', async () => {
    gh.on(`GET ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'completed' }) });
    gh.on(`PATCH ${ISSUE}`, { body: restIssue(12, { state: 'closed', state_reason: 'not_planned' }) });

    await recordedIssues().reflectState(ref, { state: 'discarded', blocked: false });

    expect(gh.one(`PATCH ${ISSUE}`).body).toEqual({ state: 'closed', state_reason: 'not_planned' });
  });
});
