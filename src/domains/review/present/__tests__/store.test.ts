import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import {
  claimAnalysis,
  claimPresentation,
  failPresentations,
  finishPresentation,
  lastAnalyzed,
  lastAskedInChat,
  latestPresentation,
  releaseAnalysis,
  requestPresentation,
  tellChatToo,
  waitingAnalyses,
} from '../store.js';
import type { Presentation } from '../types.js';

const DATA: Presentation = { summary: ['Pagina los pedidos.'], files: [], findings: [], questions: [], dropped: [] };
const HEAD = { repo: 'acme/web', pr: 12, headSha: 'aaa111' };

describe.skipIf(!TEST_DATABASE_URL)('a PR’s presentations', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_presentations').execute();
  });

  it('makes one per head, and gives the one being made to whoever asks again', async () => {
    const first = await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });

    const second = await requestPresentation(db, { ...HEAD, by: 'beto-dev', source: 'run' });

    expect(first).toMatchObject({ existing: false, row: { status: 'pending', source: 'run', requestedBy: 'ana-dev' } });
    expect(second).toMatchObject({ existing: true, row: { requestedBy: 'ana-dev' } });
  });

  it('keeps what the companion made, and makes it again only when asked to', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });
    await claimPresentation(db, HEAD.repo, HEAD.pr);
    await finishPresentation(db, HEAD, { data: DATA, source: 'reading' });

    const kept = await requestPresentation(db, { ...HEAD, by: 'beto-dev', source: 'run' });
    const again = await requestPresentation(db, { ...HEAD, by: 'beto-dev', source: 'run', again: true });

    expect(kept).toMatchObject({ existing: true, row: { status: 'ready', source: 'reading', data: DATA } });
    expect(again).toMatchObject({ existing: false, row: { status: 'pending', source: 'run', data: null, requestedBy: 'beto-dev' } });
  });

  it('gives the companion the newest one waiting, once', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });
    await requestPresentation(db, { ...HEAD, headSha: 'bbb222', by: 'ana-dev', source: 'run' });

    const first = await claimPresentation(db, HEAD.repo, HEAD.pr);
    const second = await claimPresentation(db, HEAD.repo, HEAD.pr);
    const third = await claimPresentation(db, HEAD.repo, HEAD.pr);

    expect(first).toMatchObject({ headSha: 'bbb222', status: 'running' });
    expect(second).toMatchObject({ headSha: 'aaa111', status: 'running' });
    expect(third).toBeNull();
  });

  it('keeps what an analysis asked in the chat looks at and where it was asked, also when made again (#1149)', async () => {
    // Arrange
    await requestPresentation(db, { ...HEAD, by: 'ronin', source: 'run' });
    await claimPresentation(db, HEAD.repo, HEAD.pr);
    await finishPresentation(db, HEAD, { data: DATA, source: 'run' });
    const own = await lastAskedInChat(db, HEAD.repo, HEAD.pr);

    // Act
    const asked = await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'reading', again: true, focus: 'los cupones', askedIn: 'conv-1' });
    const plain = await requestPresentation(db, { ...HEAD, headSha: 'bbb222', by: 'ana-dev', source: 'reading' });

    // Assert
    expect(own).toBeNull();
    expect(asked.row).toMatchObject({ focus: 'los cupones', askedIn: 'conv-1' });
    expect(plain.row).toMatchObject({ focus: null, askedIn: null });
    expect(await lastAskedInChat(db, HEAD.repo, HEAD.pr)).toMatchObject({ headSha: 'aaa111', askedIn: 'conv-1' });
  });

  it('tells the chat about one already being made, if no chat asked for it (#1149)', async () => {
    // Arrange
    await requestPresentation(db, { ...HEAD, by: 'ronin', source: 'run' });

    // Act
    await tellChatToo(db, HEAD, 'conv-1');
    await tellChatToo(db, HEAD, 'conv-2');

    // Assert
    expect(await lastAskedInChat(db, HEAD.repo, HEAD.pr)).toMatchObject({ askedIn: 'conv-1', focus: null, status: 'pending' });
  });

  it('fails what waits when the companion can’t go on', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'reading' });

    await failPresentations(db, HEAD.repo, HEAD.pr, 'solo un pull request abierto');

    expect(await latestPresentation(db, HEAD.repo, HEAD.pr, HEAD.headSha)).toMatchObject({ status: 'failed', error: 'solo un pull request abierto' });
  });

  it('shows the head’s, or else the last one of the PR', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });
    await finishPresentation(db, HEAD, { error: 'el agente no respondió' });

    const older = await latestPresentation(db, 'acme/web', 12, 'bbb222');
    const none = await latestPresentation(db, 'acme/web', 13, 'bbb222');

    expect(older).toMatchObject({ headSha: 'aaa111', status: 'failed', error: 'el agente no respondió' });
    expect(none).toBeNull();
  });

  it('counts one whose companion went as failed: it isn’t claimed, and is made again', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });
    await db
      .updateTable('pr_presentations')
      .set({ requested_at: sql<string>`now() - interval '1 hour'` })
      .execute();

    const claimed = await claimPresentation(db, HEAD.repo, HEAD.pr);
    const again = await requestPresentation(db, { ...HEAD, by: 'beto-dev', source: 'run' });

    expect(claimed).toBeNull();
    expect(again).toMatchObject({ existing: false, row: { status: 'pending', requestedBy: 'beto-dev' } });
  });

  it('reads the findings saved before #1149 with the new kinds', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'run' });
    const old = ['alternative', 'parameter', 'untested', 'risk'].map((kind) => ({ path: 'src/a.ts', kind, title: kind, text: 'x' }));
    await db
      .updateTable('pr_presentations')
      .set({ status: 'ready', data: JSON.stringify({ ...DATA, findings: old }) })
      .execute();

    const read = await latestPresentation(db, HEAD.repo, HEAD.pr, HEAD.headSha);

    expect(read?.data?.findings.map((f) => f.kind)).toEqual(['decision', 'decision', 'risk', 'risk']);
  });

  it('leaves the review’s analyses to the tick: the companion neither takes nor fails them (#1244)', async () => {
    // Arrange
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'review', focus: 'los permisos' });

    // Act
    const companion = await claimPresentation(db, HEAD.repo, HEAD.pr);
    await failPresentations(db, HEAD.repo, HEAD.pr, 'el compañero se fue');
    const waiting = await waitingAnalyses(db, HEAD.repo);

    // Assert
    expect(companion).toBeNull();
    expect(waiting).toMatchObject([{ headSha: HEAD.headSha, status: 'pending', source: 'review', focus: 'los permisos' }]);
  });

  it('gives an analysis to one process only, and takes it back to waiting without quota (#1244)', async () => {
    // Arrange
    await requestPresentation(db, { ...HEAD, by: 'ana-dev', source: 'review' });

    // Act
    const first = await claimAnalysis(db, HEAD);
    const second = await claimAnalysis(db, HEAD);
    await releaseAnalysis(db, HEAD);
    const again = await waitingAnalyses(db, HEAD.repo);

    // Assert
    expect(first).toMatchObject({ status: 'running' });
    expect(second).toBeNull();
    expect(again).toHaveLength(1);
  });

  it('starts the automatic review’s as being made (#1244)', async () => {
    // Act
    const { row } = await requestPresentation(db, { ...HEAD, by: 'ronin', source: 'review', again: true, running: true });

    // Assert
    expect(row).toMatchObject({ status: 'running', source: 'review' });
    expect(await waitingAnalyses(db, HEAD.repo)).toEqual([]);
  });

  it('knows the head of the last analysis made', async () => {
    // Arrange
    await requestPresentation(db, { ...HEAD, headSha: 'aaa', by: 'ana-dev', source: 'reading' });
    await db.updateTable('pr_presentations').set({ status: 'ready', finished_at: new Date().toISOString() }).execute();
    await requestPresentation(db, { ...HEAD, headSha: 'bbb', by: 'ana-dev', source: 'reading', since: 'aaa' });

    // Act
    const last = await lastAnalyzed(db, HEAD.repo, HEAD.pr);

    // Assert
    expect(last).toBe('aaa');
  });
});
