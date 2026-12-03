import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { createRequest, getRequest, updateRequest, type PortalRequest } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));

// A big one's GitHub issue, handed to ronin by assigning it.
const gh = { addIssueAssignees: vi.fn(async (..._args: unknown[]) => {}), commentOnIssue: vi.fn(async (..._args: unknown[]) => {}) };
vi.mock('@platform/github/github.js', () => gh);
vi.mock('@platform/github/assignable.js', () => ({ roninAssignable: () => true, roninAssignees: () => ['ronin-agent'] }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/tienda' }] }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: async (_e: unknown, fn: () => Promise<unknown>) => fn() }));

const { deciderToken, devDecide, dropDeciderToken, parseDevDecision } = await import('../dev-decision.js');
const { roundsSinceRedirect } = await import('../requests.js');

async function waiting(over: Partial<PortalRequest> = {}): Promise<number> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Ana Pérez', grants: [], createdBy: 'oskr814' });
  // Every group on (#461): what these tests check is what each email says.
  await setMailPrefs(user.id, { answer: true, updates: true });
  const r = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'backoffice', text: 'El total en negrita', images: [] });
  await updateRequest(r.number, (x) => {
    x.status = 'awaiting-dev';
    x.verdict = { kind: 'minor', proposal: 'El total en negrita.', summary: 's', at: '' };
    Object.assign(x, over);
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  (config.dashboard as { sessionSecret: string }).sessionSecret = 's'.repeat(40);
  sendMail.mockClear();
  for (const fn of Object.values(gh)) fn.mockClear();
});

describe("a dev's decision on a request (#353)", () => {
  it('reads the decision, and asks for a reason only to decline it', () => {
    expect(parseDevDecision({ decision: 'deploy' })).toEqual({ decision: 'deploy' });
    expect(parseDevDecision({ decision: 'decline', reason: '  Ya no aplica  ' })).toEqual({ decision: 'decline', reason: 'Ya no aplica' });
    expect(() => parseDevDecision({ decision: 'decline', reason: ' ' })).toThrow(/motivo/);
    expect(() => parseDevDecision({ decision: 'merge' })).toThrow(/deploy, review, decline o redirect/);
  });

  it('deploy: approved for ronin, the token sealed until the PR, and the worker opens the issue', async () => {
    const n = await waiting();
    const launch = vi.fn(async () => {});
    const r = await devDecide(n, { decision: 'deploy', by: 'ana-dev', token: 'gho_inventado' }, launch);
    expect(r).toMatchObject({ status: 'approved', devDecision: { kind: 'deploy', by: 'ana-dev' } });
    expect(r.devDecision?.token).not.toContain('gho_inventado');
    expect(deciderToken(r)).toBe('gho_inventado');
    expect(r.events?.at(-1)).toMatchObject({ kind: 'dev-decided', decision: 'deploy', by: 'ana-dev' });
    expect(launch).toHaveBeenCalledWith(n);
    expect(sendMail).not.toHaveBeenCalled();
    await expect(devDecide(n, { decision: 'review', by: 'otro-dev' }, launch)).rejects.toThrow(/ya no espera/);
  });

  it("review: a reported error's fix goes to 'fixing', without a token", async () => {
    const n = await waiting({ bug: { steps: 'pasos', reproductions: [] } });
    const r = await devDecide(
      n,
      { decision: 'review', by: 'ana-dev', token: 'gho_inventado' },
      vi.fn(async () => {}),
    );
    expect(r.status).toBe('fixing');
    expect(r.devDecision).toEqual({ kind: 'review', by: 'ana-dev', at: expect.any(String) });
  });

  it('redirect: back to ronin with the dev’s approach, which starts its own adjustments (#739)', async () => {
    expect(() => parseDevDecision({ decision: 'redirect', approach: ' ' })).toThrow(/Escribe cómo hacerlo/);
    const n = await waiting({
      prototypes: [
        { at: '', messageId: 1, instruction: 'i' },
        { at: '', messageId: 2, instruction: 'i' },
      ] as unknown as PortalRequest['prototypes'],
    });
    const launch = vi.fn(async () => {});

    const r = await devDecide(n, { ...parseDevDecision({ decision: 'redirect', approach: ' Usa el filtro que ya existe ' }), by: 'ana-dev' }, launch);

    expect(r).toMatchObject({ status: 'thinking', devDecision: { kind: 'redirect', approach: 'Usa el filtro que ya existe' } });
    expect(r.redirects).toEqual([{ approach: 'Usa el filtro que ya existe', by: 'ana-dev', at: expect.any(String), roundsBefore: 2 }]);
    expect(roundsSinceRedirect(r)).toBe(0);
    expect(r.events?.at(-1)).toMatchObject({ kind: 'dev-decided', decision: 'redirect', approach: 'Usa el filtro que ya existe' });
    expect(launch).toHaveBeenCalledWith(n);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('in shadow, notes whether the dev decided what ronin would have (#739)', async () => {
    const agreed = await waiting({ shadow: { scope: 'A1', wouldRelease: true, at: '' } });
    const not = await waiting({ shadow: { scope: 'A1', wouldRelease: true, at: '' } });

    await devDecide(
      agreed,
      { decision: 'review', by: 'ana-dev' },
      vi.fn(async () => {}),
    );
    await devDecide(
      not,
      { decision: 'review', by: 'ana-dev', note: 'Con el gris del encabezado.' },
      vi.fn(async () => {}),
    );

    expect((await getRequest(agreed))?.shadow?.agreed).toBe(true);
    expect((await getRequest(not))?.shadow?.agreed).toBe(false);
  });

  it('in shadow, with points left for the dev, approving it agrees whether they answered them or not (#739)', async () => {
    const shadow = { scope: 'A1', wouldRelease: false, at: '', points: 1 };
    const answered = await waiting({ shadow });
    const unanswered = await waiting({ shadow });
    const noted = await waiting({ shadow });

    await devDecide(
      answered,
      { decision: 'review', by: 'ana-dev', answers: [{ question: '¿También en Surtidos?', answer: 'Sí' }] },
      vi.fn(async () => {}),
    );
    await devDecide(
      unanswered,
      { decision: 'review', by: 'ana-dev' },
      vi.fn(async () => {}),
    );
    await devDecide(
      noted,
      { decision: 'review', by: 'ana-dev', note: 'Con el gris del encabezado.' },
      vi.fn(async () => {}),
    );

    expect((await getRequest(answered))?.shadow?.agreed).toBe(true);
    expect((await getRequest(unanswered))?.shadow?.agreed).toBe(true);
    expect((await getRequest(noted))?.shadow?.agreed).toBe(false);
  });

  it('decline: closes it with the reason, which the person gets in those words, without an issue', async () => {
    const n = await waiting();
    const launch = vi.fn(async () => {});
    const r = await devDecide(n, { decision: 'decline', reason: 'Ese reporte se va a rehacer el mes que viene.', by: 'ana-dev' }, launch);
    expect(r).toMatchObject({ status: 'declined', closeNote: { text: 'Ese reporte se va a rehacer el mes que viene.', by: 'ana-dev' } });
    expect(r.messages.at(-1)?.text).toContain('Ese reporte se va a rehacer el mes que viene.');
    expect(launch).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalledOnce();
    expect((sendMail.mock.calls[0] as unknown as [{ text: string }])[0].text).toContain('Ese reporte se va a rehacer el mes que viene.');
    expect((await getRequest(n))?.events?.map((e) => e.kind)).toEqual(['dev-decided', 'closed', 'mail']);
  });

  it('approving it, keeps only the answered points of «Antes de aprobar», never declining (#413)', async () => {
    const answers = [
      { question: ' ¿También en el reporte? ', answer: ' Sí, en los dos. ' },
      { question: '¿Gris o tachado?', answer: '  ' },
      { question: 1, answer: 'x' },
    ];
    expect(parseDevDecision({ decision: 'review', answers })).toEqual({
      decision: 'review',
      answers: [{ question: '¿También en el reporte?', answer: 'Sí, en los dos.' }],
    });
    expect(parseDevDecision({ decision: 'decline', reason: 'No', answers })).toEqual({ decision: 'decline', reason: 'No' });
    expect(() => parseDevDecision({ decision: 'deploy', answers: 'sí' })).toThrow(/answers/);
    expect(parseDevDecision({ decision: 'deploy', note: ' Igual que en Reportes. ' })).toEqual({ decision: 'deploy', note: 'Igual que en Reportes.' });
    expect(parseDevDecision({ decision: 'decline', reason: 'No', note: 'x' })).toEqual({ decision: 'decline', reason: 'No' });
    expect(() => parseDevDecision({ decision: 'review', note: 'x'.repeat(2001) })).toThrow(/nota/);
    expect(() => parseDevDecision({ decision: 'deploy', answers: Array(11).fill({ question: 'q', answer: 'a' }) })).toThrow(/hasta 10/);
    const n = await waiting();
    const r = await devDecide(
      n,
      { decision: 'review', by: 'ana-dev', answers: [{ question: '¿También en el reporte?', answer: 'Sí, en los dos.' }] },
      vi.fn(async () => {}),
    );
    expect(r.devDecision).toMatchObject({ kind: 'review', answers: [{ question: '¿También en el reporte?', answer: 'Sí, en los dos.' }] });
  });

  it("a big one in the team's issue isn't approved like a small one: its spec is asked for instead (#772)", async () => {
    // Arrange
    const n = await waiting({ status: 'big', verdict: { kind: 'big', reason: 'Toca el servidor.', summary: 's', at: '' }, issue: { number: 109, url: '' } });

    // Act: both settled before looking, so neither rejects unheard while the other is awaited.
    const [deploy, review] = await Promise.allSettled([
      devDecide(n, { decision: 'deploy', note: 'Con el formato de siempre.', by: 'ana-dev', token: 'gho_inventado' }),
      devDecide(n, { decision: 'review', by: 'ana-dev' }),
    ]);

    // Assert
    expect(deploy).toMatchObject({ status: 'rejected', reason: { message: 'Un pedido grande se decide pidiendo su spec, o no haciéndolo.' } });
    expect(review).toMatchObject({ status: 'rejected', reason: { message: 'Un pedido grande se decide pidiendo su spec, o no haciéndolo.' } });
    expect(gh.commentOnIssue).not.toHaveBeenCalled();
    expect(gh.addIssueAssignees).not.toHaveBeenCalled();
    expect((await getRequest(n))?.status).toBe('big');
  });

  it('deploy needs the session of who decides', async () => {
    const n = await waiting();
    await expect(
      devDecide(
        n,
        { decision: 'deploy', by: 'ana-dev' },
        vi.fn(async () => {}),
      ),
    ).rejects.toThrow(/sesión de GitHub/);
    expect((await getRequest(n))?.status).toBe('awaiting-dev');
  });
});
