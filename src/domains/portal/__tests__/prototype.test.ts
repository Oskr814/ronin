import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { PrototypeTarget } from '@domains/runtime/app-run.js';
import type { PrototypeDraft } from '@domains/runtime/types.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { createRequest, getRequest, MAX_PROTOTYPES, prototypePatchPath, requestImagePath, updateRequest } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal, its quotas and locks are in the database (#831).
useTestDb(['portal_requests', 'portal_users', 'quotas', 'repo_state', 'locks', 'lock_waits', 'runs', 'settings_log']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async () => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...(args as [])) }));
const makePrototype = vi.fn();
vi.mock('@domains/runtime/prototype.js', async (original) => ({
  ...(await original<typeof import('@domains/runtime/prototype.js')>()),
  makePrototype: (...args: unknown[]) => makePrototype(...args),
}));

const { APPROVED_REPLY, decideRequest, FAILED_PROTOTYPE_REPLY, proposedReply, prototypeRequest, REJECTED_REPLY } = await import('../prototype.js');
const { distinctPairs, PrototypeDeclined } = await import('@domains/runtime/prototype.js');

const shots = mkdtempSync(join(tmpdir(), 'ronin-portal-shots-'));
for (const name of ['antes-1.png', 'despues-1.png', 'despues-2.png']) writeFileSync(join(shots, name), name);

const draft: PrototypeDraft = {
  appName: 'backoffice',
  resumen: 'Envuelve el nombre en un Link.',
  mensaje: 'Ahora el nombre del cliente es un enlace.',
  antes: [{ path: join(shots, 'antes-1.png'), viewport: 'desktop', nota: 'hoy' }],
  despues: [
    { path: join(shots, 'despues-1.png'), viewport: 'desktop', nota: 'con el enlace' },
    { path: join(shots, 'despues-2.png'), viewport: 'mobile' },
  ],
  patch: 'diff --git a/x b/x\n+<Link>',
};

async function minorRequest() {
  const user = await createUser({ email: 'mf@x.com', name: 'María Fernández', grants: [], createdBy: 'oskr814' });
  // Every group on (#461): what these tests check is what each email says.
  await setMailPrefs(user.id, { answer: true, updates: true });
  const r = await createRequest({ userId: user.id, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'El nombre del cliente como enlace', images: [] });
  await updateRequest(r.number, (x) => {
    x.status = 'minor';
    x.verdict = { kind: 'minor', proposal: 'Un enlace', instruction: 'Pedido N° 2, Admin', summary: 'ClientInfoPanel.tsx', at: '' };
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
  makePrototype.mockReset();
});

describe('portal prototype', () => {
  it('shows the befores and afters side by side, keeps the diff for the team and tells the person', async () => {
    const n = await minorRequest();
    makePrototype.mockImplementation(async (target: PrototypeTarget, deliver: (d: PrototypeDraft) => Promise<unknown>) => {
      expect(target).toMatchObject({ key: `portal-p-${n}`, appName: 'backoffice' });
      expect(await target.task({} as never, { app: { exec: vi.fn() }, stage: async (p: string) => `/out/request/${p.split('/').pop()}` })).toMatchObject({
        type: 'portal-prototype',
        requestNumber: n,
        instruction: 'Pedido N° 2, Admin',
        round: 1,
      });
      return deliver(draft);
    });
    await prototypeRequest(n);
    const r = (await getRequest(n))!;
    expect(r.status).toBe('proposed');
    expect(r.worker).toBeUndefined();
    const shown = r.messages.at(-1)!;
    expect(shown).toMatchObject({
      from: 'ronin',
      text: proposedReply(draft.mensaje, 1),
      images: ['p1-antes-1.png', 'p1-despues-1.png', 'p1-despues-2.png'],
      captions: ['Antes: hoy', 'Después: con el enlace', 'Después'],
    });
    expect(await readFile(requestImagePath(n, 'p1-despues-1.png'), 'utf8')).toBe('despues-1.png');
    expect(r.prototypes).toEqual([expect.objectContaining({ round: 1, summary: 'Envuelve el nombre en un Link.', patch: '1.diff', messageId: shown.id })]);
    expect(await readFile(prototypePatchPath(n, '1.diff'), 'utf8')).toContain('+<Link>');
    expect(r.prototypes?.[0].script).toBeUndefined();
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0]).toMatchObject([{ to: 'mf@x.com', subject: expect.stringMatching(/^Tu prototipo está listo/) }, expect.any(String)]);
  });

  it('keeps the script its captures came from, next to the diff (#411)', async () => {
    const n = await minorRequest();
    makePrototype.mockImplementation(async (_t: PrototypeTarget, deliver: (d: PrototypeDraft) => Promise<unknown>) =>
      deliver({ ...draft, script: '{"capturas": []}' }),
    );
    await prototypeRequest(n);
    expect((await getRequest(n))!.prototypes).toEqual([expect.objectContaining({ patch: '1.diff', script: '1.guion.json' })]);
    expect(await readFile(prototypePatchPath(n, '1.guion.json'), 'utf8')).toBe('{"capturas": []}\n');
  });

  it('cancelled while it was being drawn, it is left cancelled and nobody is told', async () => {
    const n = await minorRequest();
    makePrototype.mockImplementation(async (_t: PrototypeTarget, deliver: (d: PrototypeDraft) => Promise<unknown>) => {
      await updateRequest(n, (x) => {
        x.status = 'cancelled';
      });
      return deliver(draft);
    });
    await prototypeRequest(n);
    expect((await getRequest(n))?.status).toBe('cancelled');
    expect((await getRequest(n))?.prototypes).toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('leaves out a pair where nothing changes and a repeated one, and numbers the rest in order (#409)', async () => {
    const n = await minorRequest();
    const dir = mkdtempSync(join(tmpdir(), 'ronin-portal-pairs-'));
    const shot = (name: string, content: string) => {
      writeFileSync(join(dir, name), content);
      return { path: join(dir, name), viewport: 'desktop' as const };
    };
    const repeated: PrototypeDraft = {
      ...draft,
      antes: [shot('a1.png', 'tabla'), shot('a2.png', 'menú'), shot('a3.png', 'tabla'), shot('a4.png', 'reporte')],
      despues: [shot('d1.png', 'tabla con hora'), shot('d2.png', 'menú'), shot('d3.png', 'tabla con hora'), shot('d4.png', 'reporte con hora')],
    };
    makePrototype.mockImplementation(async (_t: PrototypeTarget, deliver: (d: PrototypeDraft) => Promise<unknown>) => deliver(repeated));
    await prototypeRequest(n);
    const shown = (await getRequest(n))!.messages.at(-1)!;
    expect(shown.images).toEqual(['p1-antes-1.png', 'p1-despues-1.png', 'p1-antes-2.png', 'p1-despues-2.png']);
    expect(await readFile(requestImagePath(n, 'p1-despues-2.png'), 'utf8')).toBe('reporte con hora');
  });

  it('all pairs alike, it still shows the first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ronin-portal-pairs-'));
    writeFileSync(join(dir, 'same.png'), 'igual');
    const same = { path: join(dir, 'same.png'), viewport: 'desktop' as const };
    expect(await distinctPairs({ ...draft, antes: [same, same], despues: [same, same] })).toEqual([0]);
  });

  it('a proposal without a prototype, turned down, goes to the team saying so (#409)', async () => {
    const n = await minorRequest();
    await updateRequest(n, (x) => {
      x.status = 'proposed';
      x.proposals = 1;
      x.verdict = { kind: 'minor', proposal: 'Sin los anulados', prototype: false, summary: '', at: '' };
    });
    const rejected = await decideRequest(
      n,
      'rechazar',
      '',
      vi.fn(async () => {}),
    );
    expect(rejected.verdict).toMatchObject({ kind: 'big', reason: 'La persona no aprobó la propuesta.' });
  });

  it('counts the adjustments left in its reply', () => {
    expect(proposedReply('Así.', 1)).toContain(`quedan ${MAX_PROTOTYPES - 1} ajustes`);
    expect(proposedReply('Así.', MAX_PROTOTYPES)).toContain('el último ajuste');
  });

  it('tries twice, then hands the request to the team', async () => {
    const n = await minorRequest();
    makePrototype.mockRejectedValue(new Error('docker compose up falló'));
    await prototypeRequest(n);
    expect(makePrototype).toHaveBeenCalledTimes(2);
    const r = (await getRequest(n))!;
    expect(r).toMatchObject({
      status: 'big',
      verdict: { kind: 'big', reason: 'No se pudo armar el prototipo: docker compose up falló', summary: 'ClientInfoPanel.tsx' },
    });
    expect(r.messages.at(-1)?.text).toBe(FAILED_PROTOTYPE_REPLY);
    // The person hears now; the team, once the worker opened its issue.
    expect(sendMail.mock.calls.map((c) => (c as unknown as [{ to: string }])[0].to)).toEqual(['mf@x.com']);
    // Each attempt's failure, the hand-over and its email, in its activity (#132).
    expect((await getRequest(n))?.events?.map((e) => e.kind)).toEqual(['failed', 'failed', 'classified', 'mail']);
    expect((await getRequest(n))?.events?.[0]).toMatchObject({ step: 'prototype', error: 'docker compose up falló' });
  });

  it('when the agent finds no prototype to make, does not try again', async () => {
    const n = await minorRequest();
    makePrototype.mockRejectedValue(new PrototypeDeclined('esa pantalla no existe en esta aplicación'));
    await prototypeRequest(n);
    expect(makePrototype).toHaveBeenCalledOnce();
    expect((await getRequest(n))?.status).toBe('big');
  });

  it('approved, it waits for a dev to decide (#353); turned down, the worker opens the team’s issue, with the person’s note', async () => {
    const approve = await minorRequest();
    const launch = vi.fn(async () => {});
    await expect(decideRequest(approve, 'aprobar', '', launch)).rejects.toThrow(/no espera tu decisión/);
    await updateRequest(approve, (x) => {
      x.status = 'proposed';
    });
    const approved = await decideRequest(approve, 'aprobar', '', launch);
    expect(approved).toMatchObject({ status: 'awaiting-dev', decision: { kind: 'approved' }, events: [{ kind: 'decided', decision: 'approved' }] });
    expect(approved.messages.at(-1)?.text).toBe(APPROVED_REPLY);
    // No issue until a dev decides: the team hears it waits for them.
    expect(launch).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalledOnce();
    expect((sendMail.mock.calls[0] as unknown as [{ subject: string; text: string }])[0]).toMatchObject({
      subject: expect.stringMatching(/^\[ronin\] Pedido P-\d+ para decidir/),
      text: expect.stringContaining('Aprobar y desplegar'),
    });
    expect((await getRequest(approve))?.events?.at(-1)).toMatchObject({ kind: 'mail', to: 'team' });

    sendMail.mockClear();
    const reject = (await createRequest({ userId: approved.userId, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Otra', images: [] })).number;
    await updateRequest(reject, (x) => {
      x.status = 'proposed';
      x.verdict = { kind: 'minor', proposal: 'p', instruction: 'i', summary: 's', at: '' };
    });
    launch.mockClear();
    const rejected = await decideRequest(reject, 'rechazar', '  No era esa pantalla  ', launch);
    expect(rejected).toMatchObject({
      status: 'big',
      decision: { kind: 'rejected' },
      verdict: { kind: 'big', reason: 'La persona no aprobó el prototipo.', proposal: 'p' },
    });
    expect(rejected.messages.slice(-2).map((m) => [m.from, m.text])).toEqual([
      ['person', 'No era esa pantalla'],
      ['ronin', REJECTED_REPLY],
    ]);
    expect(sendMail).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledWith(reject);
    await expect(decideRequest(reject, 'aprobar', '', launch)).rejects.toThrow(/no espera tu decisión/);
  });
});

// #508: without quota it isn't a failure, nor the team's: it waits, and the
// person hears when, once.
describe('portal prototype without Claude quota', () => {
  it('stays where it was, tells the person when it resumes once, and goes to nobody', async () => {
    const { withActiveRepo } = await import('@platform/agents/repo-context.js');
    const { AgentQuotaError } = await import('@platform/agents/errors.js');
    const { quotaReply } = await import('../quota.js');
    const n = await minorRequest();
    const error = new AgentQuotaError('limit', { resetAt: '2099-01-01T05:00:00.000Z' });
    makePrototype.mockRejectedValue(error);
    const inRepo = () => withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: '/nope' }, () => prototypeRequest(n));

    await inRepo();
    await inRepo();

    const r = (await getRequest(n))!;
    expect(makePrototype).toHaveBeenCalledTimes(2);
    expect(r.status).toBe('minor');
    expect(r.worker).toBeUndefined();
    expect(r.messages.filter((m) => m.text === quotaReply(error))).toHaveLength(1);
    expect(r.messages.at(-1)?.text).toMatch(/^Ahora mismo no tengo capacidad para seguir con tu pedido\. Lo retomo el /);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
