import { beforeEach, describe, expect, it } from 'vitest';
import type { ExternalRef, IdentityRef } from '../contract/common.js';
import type { CodeIntegration, ProjectRef } from '../contract/code.js';
import { expectActorConsistent, expectIntegrationError, expectOptional, readAll } from './common.js';

// The code role's contract battery (#501, §10). Like the issues one, it
// talks only to the contract and to the harness, which arranges the world
// for the fake now and for each real adapter, with recordings, from S3.

export interface CodeWorld {
  // A commit on the project's branch (creating it); returns its sha.
  push(branch: string): Promise<string>;
  // A person approves the change.
  approve(ref: ExternalRef, by: IdentityRef): Promise<void>;
  // A person asks for changes.
  requestChanges(ref: ExternalRef, by: IdentityRef): Promise<void>;
  // The base's rules ask for this many approvals; 0, no rule about reviews.
  requireApprovals(base: string, count: number): Promise<void>;
  commentCount(ref: ExternalRef): Promise<number>;
  // An account that can't see the project.
  outsider(login: string): Promise<void>;
  // How many changes the branch has, whatever their state.
  changeCount(branch: string): Promise<number>;
  // The API's next answer is its rate limit; returns the reset it announces.
  rateLimitNext(): Promise<Date>;
}

export interface CodeHarness {
  integration: CodeIntegration;
  world: CodeWorld;
  // A project with its base branch already there.
  project: ProjectRef;
  base: string;
  // A person who can approve and merge.
  person: IdentityRef;
  missingRef: ExternalRef;
}

export function describeCodeContract(name: string, makeHarness: () => Promise<CodeHarness>): void {
  describe(`contrato de código: ${name}`, () => {
    let h: CodeHarness;
    let code: CodeIntegration;
    let branches = 0;

    beforeEach(async () => {
      h = await makeHarness();
      code = h.integration;
    });

    const open = async (title = 'Un cambio') => {
      const branch = `contract/${++branches}`;
      const sha = await h.world.push(branch);
      const ref = await code.openChange({ project: h.project, branch, base: h.base, title, body: 'Para probar' });

      return { ref, branch, sha };
    };

    const cursorNow = async () => (await readAll((c) => code.changedSince(h.project, c), null)).next;

    const nothingNewSince = async (cursor: string) => {
      const page = await code.changedSince(h.project, cursor);

      expect(page.items).toEqual([]);
      expect(page.hasMore).toBe(false);
    };

    it('expone su actor, y distinctActor sale de su perfil', () => {
      expectActorConsistent(code);
    });

    it('tiene setAutoMerge si y solo si tiene auto-merge propio', () => {
      expectOptional(code, 'setAutoMerge', code.capabilities.nativeAutoMerge);
    });

    it('abre un cambio desde una rama', async () => {
      const branch = `contract/${++branches}`;
      const sha = await h.world.push(branch);

      const ref = await code.openChange({ project: h.project, branch, base: h.base, title: 'Exportar pedidos', body: 'En CSV', draft: true });

      expect(ref).toMatchObject({ connectionId: code.connectionId });
      expect(await code.getChange(ref)).toMatchObject({
        project: h.project,
        branch,
        base: h.base,
        headSha: sha,
        title: 'Exportar pedidos',
        body: 'En CSV',
        state: 'open',
        draft: true,
        checks: [],
        reviews: [],
        autoMerge: false,
      });
    });

    it('abrir otra vez la misma rama devuelve el mismo cambio y no abre otro', async () => {
      const { ref, branch } = await open();
      const cursor = await cursorNow();

      const again = await code.openChange({ project: h.project, branch, base: h.base, title: 'Otro título', body: '' });

      expect(again).toEqual(ref);
      expect(await h.world.changeCount(branch)).toBe(1);
      await nothingNewSince(cursor);
    });

    it('no abre un cambio de una rama que no existe', async () => {
      const opening = code.openChange({ project: h.project, branch: 'contract/no-existe', base: h.base, title: 'Nada', body: '' });

      await expectIntegrationError(opening, 'invalid');
    });

    it('dice not_found por lo que no existe', async () => {
      await expectIntegrationError(code.getChange(h.missingRef), 'not_found');
      await expectIntegrationError(code.comment(h.missingRef, 'Hola', 'k-missing'), 'not_found');
      await expectIntegrationError(code.merge(h.missingRef, h.person), 'not_found');
    });

    it('lee varios cambios a la vez, en el orden pedido, y dice not_found si falta uno', async () => {
      const a = await open('A');
      const b = await open('B');
      await code.setStatus(b.ref, { name: 'ronin/review', state: 'pending' });

      const read = await code.getChanges([b.ref, a.ref]);

      expect(read.map((c) => [c.ref.id, c.headSha, c.checks.map((k) => k.name)])).toEqual([
        [b.ref.id, b.sha, ['ronin/review']],
        [a.ref.id, a.sha, []],
      ]);
      await expectIntegrationError(code.getChanges([a.ref, h.missingRef]), 'not_found');
    });

    it('lee con el cursor lo que cambió, y releer sin cambios no trae nada', async () => {
      const a = await open('A');
      const b = await open('B');

      const read = await readAll((c) => code.changedSince(h.project, c), null);

      expect(read.items.map((c) => c.ref.id)).toEqual(expect.arrayContaining([a.ref.id, b.ref.id]));
      await nothingNewSince(read.next);
    });

    it('un push trae otra vez el cambio, con su head nuevo y sin los checks del anterior', async () => {
      const a = await open('A');
      await open('B');
      await code.setStatus(a.ref, { name: 'ronin/review', state: 'success' });
      const cursor = await cursorNow();
      const sha = await h.world.push(a.branch);

      const read = await readAll((c) => code.changedSince(h.project, c), cursor);

      expect(read.items.map((c) => [c.ref.id, c.headSha, c.checks])).toEqual([[a.ref.id, sha, []]]);
      await nothingNewSince(read.next);
    });

    it('edita un cambio, y editarlo igual no escribe nada', async () => {
      const { ref } = await open();
      await code.updateChange(ref, { title: 'Título nuevo', draft: false });
      const cursor = await cursorNow();

      await code.updateChange(ref, { title: 'Título nuevo' });

      expect((await code.getChange(ref)).title).toBe('Título nuevo');
      await nothingNewSince(cursor);
    });

    it('una persona cambia el título, la descripción y si es un borrador', async () => {
      const { ref } = await open();

      await code.updateChange(ref, { title: 'Otro título', body: 'Otra descripción', draft: true }, h.person);
      const drafted = await code.getChange(ref);
      await code.updateChange(ref, { draft: false }, h.person);

      expect(drafted).toMatchObject({ title: 'Otro título', body: 'Otra descripción', draft: true });
      expect((await code.getChange(ref)).draft).toBe(false);
    });

    it('dice a quién no le llega una mención', async (ctx) => {
      if (!code.unreachable || !h.person.login) return ctx.skip();

      await h.world.outsider('persona-de-fuera');

      expect(await code.unreachable(h.project, [h.person.login, 'persona-de-fuera'])).toEqual(['persona-de-fuera']);
    });

    it('comenta una vez por clave, también en una línea', async () => {
      const { ref } = await open();
      const general = await code.comment(ref, 'Listo', 'k-1');
      const onLine = await code.comment(ref, 'Acá', 'k-2', { path: 'src/a.ts', line: 3 });
      const cursor = await cursorNow();

      const again = await code.comment(ref, 'Acá', 'k-2', { path: 'src/a.ts', line: 3 });

      expect(again).toEqual(onLine);
      expect(general.id).not.toBe(onLine.id);
      expect(await h.world.commentCount(ref)).toBe(2);
      await nothingNewSince(cursor);
    });

    it('pone un estado propio entre los checks, y el mismo nombre lo reemplaza', async () => {
      const { ref } = await open();
      await code.setStatus(ref, { name: 'ronin/review', state: 'pending' });

      await code.setStatus(ref, { name: 'ronin/review', state: 'success' });

      expect((await code.getChange(ref)).checks).toEqual([expect.objectContaining({ name: 'ronin/review', state: 'success' })]);
    });

    it('un estado de error de ronin se ve como un check fallido', async () => {
      const { ref } = await open();

      await code.setStatus(ref, { name: 'ronin/review', state: 'error', description: 'La review no terminó' });

      expect((await code.getChange(ref)).checks).toEqual([expect.objectContaining({ name: 'ronin/review', state: 'failure' })]);
    });

    it('dice el número del cambio, el de su ref por número, cuándo se abrió y cuántos archivos cambia', async () => {
      const { ref } = await open();

      const change = await code.getChange(ref);

      expect(code.changeRef(h.project, change.number).id).toBe(ref.id);
      expect(change.createdAt).toBeInstanceOf(Date);
      expect(change.createdAt.getTime()).toBeLessThanOrEqual(change.updatedAt.getTime());
      expect(Number.isInteger(change.changedFiles) && change.changedFiles >= 0).toBe(true);
    });

    it('mergea a nombre de una persona, y mergear otra vez no hace nada', async () => {
      const { ref } = await open();
      await h.world.approve(ref, h.person);
      await code.merge(ref, h.person);
      const cursor = await cursorNow();

      await code.merge(ref, h.person);

      expect((await code.getChange(ref)).state).toBe('merged');
      await nothingNewSince(cursor);
    });

    it('no mergea con la cuenta de la integración', async (ctx) => {
      if (!code.actor.distinctActor || !code.actor.identity) return ctx.skip();

      const { ref } = await open();

      await expectIntegrationError(code.merge(ref, code.actor.identity), 'forbidden');
      expect((await code.getChange(ref)).state).toBe('open');
    });

    it('no prende el auto-merge con la cuenta de la integración', async (ctx) => {
      if (!code.setAutoMerge || !code.actor.distinctActor || !code.actor.identity) return ctx.skip();

      const { ref } = await open();

      await expectIntegrationError(code.setAutoMerge(ref, code.actor.identity), 'forbidden');
      expect((await code.getChange(ref)).autoMerge).toBe(false);
    });

    it('prende y apaga el auto-merge a nombre de una persona', async (ctx) => {
      if (!code.setAutoMerge) return ctx.skip();

      const { ref } = await open();
      await code.setAutoMerge(ref, h.person);
      const on = (await code.getChange(ref)).autoMerge;

      await code.setAutoMerge(ref, null);

      expect(on).toBe(true);
      expect((await code.getChange(ref)).autoMerge).toBe(false);
    });

    it('si el head se movió desde lo aprobado, dice conflict y no mergea', async () => {
      const { ref, sha, branch } = await open();
      await h.world.approve(ref, h.person);
      await h.world.push(branch);

      await expectIntegrationError(code.merge(ref, h.person, { expectedHeadSha: sha }), 'conflict');

      expect((await code.getChange(ref)).state).toBe('open');
    });

    it('says what the reviews decide under the base rules, and the commit each review was left on', async () => {
      const { ref, sha, branch } = await open();
      await h.world.requireApprovals(h.base, 0);
      const unruled = (await code.getChange(ref)).reviewDecision;
      await h.world.requireApprovals(h.base, 1);
      const required = (await code.getChange(ref)).reviewDecision;
      await h.world.approve(ref, h.person);
      const approved = (await code.getChange(ref)).reviewDecision;
      const pushed = await h.world.push(branch);

      await h.world.requestChanges(ref, h.person);

      const change = await code.getChange(ref);
      expect([unruled, required, approved]).toEqual([null, 'review_required', 'approved']);
      expect(change.reviewDecision).toBe('changes_requested');
      expect(change.reviews).toEqual([
        expect.objectContaining({ author: expect.objectContaining({ login: h.person.login }), state: 'changes_requested', commitSha: pushed }),
      ]);
      expect(pushed).not.toBe(sha);
    });

    it('dice rate_limited con cuándo se reinicia, y se reintenta', async () => {
      const { ref } = await open();
      const resetAt = await h.world.rateLimitNext();

      const error = await expectIntegrationError(code.getChange(ref), 'rate_limited');

      expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
      expect(error.retryable).toBe(true);
      expect((await code.getChange(ref)).state).toBe('open');
    });

    it('quota() says the API limit ran out, with when it resets, if it can say', async (ctx) => {
      const { ref } = await open();
      const resetAt = await h.world.rateLimitNext();
      await expectIntegrationError(code.getChange(ref), 'rate_limited');

      const quota = await code.quota();
      if (quota === null) return ctx.skip();

      expect(quota.exhausted).toBe(true);
      expect(quota.resetAt?.getTime()).toBe(resetAt.getTime());
    });

    it('quota() of a fresh connection is not exhausted, if it can say', async (ctx) => {
      const quota = await code.quota();
      if (quota === null) return ctx.skip();

      expect(quota.exhausted).toBe(false);
      expect(quota.resetAt).toBeNull();
    });
  });
}
