import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkState } from '@platform/db/schema.js';
import type { ProjectRef } from '../contract/code.js';
import type { ExternalRef, IdentityRef } from '../contract/common.js';
import type { ExternalWork, IssuesIntegration, TaskView } from '../contract/issues.js';
import { expectActorConsistent, expectIntegrationError, expectOptional, readAll } from './common.js';
import { describeIssuesReads } from './issues-reads.js';
import { describeSubWorks } from './issues-sub-works.js';

// The issues role's contract battery (#501, §10). It runs against the fake
// now and, from S3, against each real adapter with its API's recorded
// answers: the harness is how each one arranges the world (the fake through
// its control API, a real adapter by replaying a recording), so the battery
// only talks to the contract and to this harness.

export interface IssuesWorld {
  // A work created by a person in the tracker, open and unassigned.
  createWork(input: { title: string; body?: string }): Promise<ExternalRef>;
  // A person assigns it, in the tracker, to the connection's own account.
  // Not where that account can't be assigned (a GitHub App's bot).
  assignToConnection?(ref: ExternalRef): Promise<void>;
  // A person closes it in the tracker, as done.
  closeWork(ref: ExternalRef): Promise<void>;
  // A person edits it in the tracker.
  editWork(ref: ExternalRef, patch: { title: string }): Promise<void>;
  commentCount(ref: ExternalRef): Promise<number>;
  // A person comments on it in the tracker; returns how the tracker names them.
  commentAsPerson(ref: ExternalRef, body: string): Promise<string>;
  // Unless capabilities.tasks is 'none': its tasks as the tracker shows
  // them (its sub-issues, its checklist).
  tasks?(ref: ExternalRef): Promise<TaskView[]>;
  // With capabilities.subWorks: its child works, oldest first (#1002).
  subWorks?(ref: ExternalRef): Promise<ExternalWork[]>;
  // With capabilities.proposals: a person proposes it from the tracker.
  propose?(ref: ExternalRef): Promise<void>;
  // With capabilities.transitions: a work and a state the tracker has no way to.
  noTransition?(): Promise<{ ref: ExternalRef; state: WorkState }>;
  // With capabilities.planning: the project and cycle it's in, by their ids.
  // The tracker starts with two cycles and a person.
  planned?(ref: ExternalRef): Promise<{ projectId?: string; cycleId?: string }>;
  // With uploadImage: what the tracker keeps at that URL, or null.
  image?(url: string): Promise<{ name: string; contentType: string; size: number } | null>;
  // The API's next answer is its rate limit; returns the reset it announces.
  rateLimitNext(): Promise<Date>;
}

export interface IssuesHarness {
  integration: IssuesIntegration;
  world: IssuesWorld;
  // An account of a person in the tracker, who can be assigned.
  person: IdentityRef;
  // A ref of this connection to nothing.
  missingRef: ExternalRef;
  // A project the connection creates works for.
  project: ProjectRef;
}

export function describeIssuesContract(name: string, makeHarness: () => Promise<IssuesHarness>): void {
  describe(`contrato de issues: ${name}`, () => {
    let h: IssuesHarness;
    let issues: IssuesIntegration;

    beforeEach(async () => {
      h = await makeHarness();
      issues = h.integration;
    });

    const nothingNewSince = async (cursor: string) => {
      const page = await issues.changedSince(cursor);

      expect(page.items).toEqual([]);
      expect(page.hasMore).toBe(false);
    };

    const cursorNow = async () => (await readAll((c) => issues.changedSince(c), null)).next;

    it('expone su actor, y distinctActor sale de su perfil', () => {
      expectActorConsistent(issues);
    });

    describeIssuesReads(() => h);
    describeSubWorks(() => h);

    it('tiene cada operación opcional si y solo si tiene su capacidad', () => {
      expectOptional(issues, 'reflectTasks', issues.capabilities.tasks !== 'none' || issues.capabilities.subWorks);
      expectOptional(issues, 'proposals', issues.capabilities.proposals);
      for (const op of ['planning', 'createProject', 'setCycle'] as const) expectOptional(issues, op, issues.capabilities.planning);
    });

    it('lista los trabajos abiertos del proyecto, el último que cambió primero, sin los cerrados', async () => {
      const older = await h.world.createWork({ title: 'Antes' });
      const closed = await h.world.createWork({ title: 'Cerrado' });
      await issues.reflectState(closed, { state: 'done', blocked: false });
      const made = await issues.create({ title: 'Después', body: 'Lo creó ronin', project: h.project }, 'abiertos-1');

      const open = await issues.openWorks({ project: h.project });

      const ids = open.map((w) => w.ref.id);
      expect(ids).toContain(older.id);
      expect(ids).not.toContain(closed.id);
      expect(ids.indexOf(made.ref.id)).toBeLessThan(ids.indexOf(older.id));
      expect(open.every((w) => w.status === 'open')).toBe(true);
      expect(await issues.openWorks({ project: h.project, first: 1 })).toHaveLength(1);
    });

    it('lista los abiertos asignados a la cuenta de la conexión, el último que cambió primero', async (ctx) => {
      const assignToConnection = h.world.assignToConnection;
      if (!assignToConnection) {
        expect(await issues.assigned({ project: h.project })).toEqual([]);
        return ctx.skip();
      }
      const mine = await h.world.createWork({ title: 'Mío' });
      const later = await h.world.createWork({ title: 'Mío, después' });
      const closed = await h.world.createWork({ title: 'Mío, cerrado' });
      const theirs = await h.world.createWork({ title: 'De otra persona' });
      const nobody = await h.world.createWork({ title: 'Sin asignar' });
      for (const ref of [mine, later, closed]) await assignToConnection(ref);
      // The harness's person may be the connection's own account (a dev's token).
      if (h.person.id !== issues.actor.identity?.id) await issues.assign(theirs, h.person);
      await h.world.closeWork(closed);

      const assigned = await issues.assigned({ project: h.project });

      expect(assigned.map((w) => w.ref.id)).toEqual([later.id, mine.id]);
      expect(assigned.map((w) => w.ref.id)).not.toContain(nobody.id);
      expect(assigned.map((w) => w.ref.id)).not.toContain(theirs.id);
      expect(await issues.assigned({ project: h.project, first: 1 })).toHaveLength(1);
    });

    it('busca por texto y por clave, abiertos y cerrados, con la conexión en su referencia', async () => {
      const csv = await h.world.createWork({ title: 'Exportar pedidos en CSV', body: 'Para contabilidad' });
      const coupons = await h.world.createWork({ title: 'Cupones de descuento' });
      await h.world.closeWork(coupons);
      const key = (await issues.get(coupons)).key;

      const byText = await issues.search('exportar', { project: h.project });
      const byKey = await issues.search(key, { project: h.project });
      const nothing = await issues.search('zzzz-nada-coincide', { project: h.project });

      expect(byText.map((w) => w.ref.id)).toContain(csv.id);
      expect(byText.map((w) => w.ref.id)).not.toContain(coupons.id);
      expect(byKey.map((w) => w.ref.id)).toContain(coupons.id);
      expect(byKey.find((w) => w.ref.id === coupons.id)).toMatchObject({ status: 'closed', ref: { connectionId: issues.connectionId, kind: 'work' } });
      expect(nothing).toEqual([]);
    });

    it('con planificación, crea un proyecto una vez por clave, y un trabajo en él y en un ciclo, que se mueve a otro', async (ctx) => {
      if (!issues.planning || !issues.createProject || !issues.setCycle) return ctx.skip();
      if (!h.world.planned) throw new Error('con planning, el harness tiene que dar planned');
      const before = await issues.planning();
      const [current, next] = before.cycles;

      const project = await issues.createProject(
        { name: 'Cupones', description: 'Descuentos por código', content: 'La página', leadId: before.people[0]!.id },
        'proyecto-1',
      );
      const again = await issues.createProject({ name: 'Cupones', description: 'Descuentos por código', content: 'La página' }, 'proyecto-1');
      const work = await issues.create(
        { title: 'La tabla', body: 'Del proyecto', project: h.project, projectId: project.id, cycleId: current!.id },
        'en-proyecto',
      );
      await issues.setCycle(work.ref, next!.id);
      await issues.setCycle(work.ref, next!.id);

      expect(again.id).toBe(project.id);
      const after = await issues.planning();
      expect(after.projects.filter((p) => p.id === project.id)).toEqual([
        expect.objectContaining({ name: 'Cupones', description: 'Descuentos por código', lead: before.people[0]!.name }),
      ]);
      expect(current!.current).toBe(true);
      expect(await h.world.planned(work.ref)).toEqual({ projectId: project.id, cycleId: next!.id });
    });

    it('trae un trabajo abierto, con la conexión en su referencia', async () => {
      const ref = await h.world.createWork({ title: 'Exportar pedidos', body: 'En CSV' });

      const work = await issues.get(ref);

      expect(work.ref).toMatchObject({ connectionId: issues.connectionId, kind: ref.kind, id: ref.id });
      expect(work).toMatchObject({ title: 'Exportar pedidos', body: 'En CSV', status: 'open', closedReason: null, assignee: null });
      expect(work.key).toBeTruthy();
      expect(work.url).toBeTruthy();
      expect(work.stateName).toBeTruthy();
      expect(work.updatedAt).toBeInstanceOf(Date);
    });

    it('crea un trabajo abierto, con su título, su descripción y su asignado', async () => {
      const work = await issues.create({ title: 'Pedido: exportar', body: 'Lo pidió una persona', project: h.project, assignee: h.person }, 'k-new');

      expect(work.ref).toMatchObject({ connectionId: issues.connectionId, kind: 'work' });
      expect(work).toMatchObject({ title: 'Pedido: exportar', status: 'open', closedReason: null });
      expect(work.body).toContain('Lo pidió una persona');
      expect(work.assignee?.id).toBe(h.person.id);
      expect((await issues.get(work.ref)).key).toBe(work.key);
    });

    it('crea una vez por clave, y con otra clave es otro trabajo', async () => {
      const first = await issues.create({ title: 'Uno', body: 'A', project: h.project }, 'k-once');
      const cursor = await cursorNow();

      const again = await issues.create({ title: 'Uno', body: 'A', project: h.project }, 'k-once');
      await nothingNewSince(cursor);
      const other = await issues.create({ title: 'Uno', body: 'A', project: h.project }, 'k-other');

      expect(again.ref.id).toBe(first.ref.id);
      expect(other.ref.id).not.toBe(first.ref.id);
    });

    it('cambia la descripción, sin escribir si ya está así, y sigue encontrándolo por su clave', async () => {
      const work = await issues.create({ title: 'Con descripción', body: 'Antes', project: h.project }, 'k-body');

      await issues.updateBody(work.ref, 'Después');
      const cursor = await cursorNow();
      await issues.updateBody(work.ref, (await issues.get(work.ref)).body);
      await nothingNewSince(cursor);
      const again = await issues.create({ title: 'Con descripción', body: 'Antes', project: h.project }, 'k-body');

      expect((await issues.get(work.ref)).body).toContain('Después');
      expect((await issues.get(work.ref)).body).not.toContain('Antes');
      expect(again.ref.id).toBe(work.ref.id);
      await expectIntegrationError(issues.updateBody(h.missingRef, 'Nada'), 'not_found');
    });

    it('dice not_found por lo que no existe', async () => {
      await expectIntegrationError(issues.get(h.missingRef), 'not_found');
      await expectIntegrationError(issues.reflectState(h.missingRef, { state: 'in_progress', blocked: false }), 'not_found');
      await expectIntegrationError(issues.comment(h.missingRef, 'Hola', 'k-missing'), 'not_found');
      await expectIntegrationError(issues.assign(h.missingRef, h.person), 'not_found');
    });

    it('lee con el cursor lo que cambió, y releer sin cambios no trae nada', async () => {
      const a = await h.world.createWork({ title: 'A' });
      const b = await h.world.createWork({ title: 'B' });

      const read = await readAll((c) => issues.changedSince(c), null);

      expect(read.items.map((w) => w.ref.id)).toEqual(expect.arrayContaining([a.id, b.id]));
      await nothingNewSince(read.next);
    });

    it('trae otra vez, una vez y como está ahora, lo que cambió después del cursor', async () => {
      const a = await h.world.createWork({ title: 'A' });
      await h.world.createWork({ title: 'B' });
      const cursor = await cursorNow();
      await h.world.editWork(a, { title: 'A, corregido' });

      const read = await readAll((c) => issues.changedSince(c), cursor);

      expect(read.items.map((w) => [w.ref.id, w.title])).toEqual([[a.id, 'A, corregido']]);
      await nothingNewSince(read.next);
    });

    it('refleja el estado, y reflejarlo otra vez no escribe nada', async () => {
      const ref = await h.world.createWork({ title: 'Mover' });
      await issues.reflectState(ref, { state: 'in_progress', blocked: false });
      const cursor = await cursorNow();

      await issues.reflectState(ref, { state: 'in_progress', blocked: false });

      expect((await issues.get(ref)).status).toBe('open');
      await nothingNewSince(cursor);
    });

    it('muestra el bloqueo y lo saca sin mover el estado, y reflejarlo otra vez no escribe nada', async () => {
      const ref = await h.world.createWork({ title: 'Trabar' });
      await issues.reflectState(ref, { state: 'in_progress', blocked: false });
      const before = await issues.get(ref);
      // A tracker that doesn't show a block (GitHub Issues) says nothing of it.
      if (before.blocked === undefined) {
        const cursor = await cursorNow();

        await issues.reflectState(ref, { state: 'in_progress', blocked: true });

        await nothingNewSince(cursor);
        expect((await issues.get(ref)).blocked).toBeUndefined();
        return;
      }

      await issues.reflectState(ref, { state: 'in_progress', blocked: true });
      const blocked = await issues.get(ref);
      const cursor = await cursorNow();
      await issues.reflectState(ref, { state: 'in_progress', blocked: true });
      await nothingNewSince(cursor);
      await issues.reflectState(ref, { state: 'in_progress', blocked: false });

      expect(before.blocked).toBe(false);
      expect(blocked).toMatchObject({ blocked: true, status: 'open', stateName: before.stateName });
      expect(await issues.get(ref)).toMatchObject({ blocked: false, stateName: before.stateName });
    });

    it('cierra como hecho o como descartado', async () => {
      const done = await h.world.createWork({ title: 'Hecho' });
      const discarded = await h.world.createWork({ title: 'Descartado' });

      await issues.reflectState(done, { state: 'done', blocked: false });
      await issues.reflectState(discarded, { state: 'discarded', blocked: false });

      expect(await issues.get(done)).toMatchObject({ status: 'closed', closedReason: 'completed' });
      expect(await issues.get(discarded)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    });

    it('no reabre un trabajo que una persona cerró: reflejar un estado abierto no escribe nada', async () => {
      const ref = await h.world.createWork({ title: 'Cerrado enseguida' });
      await issues.reflectState(ref, { state: 'ready', blocked: false });
      await h.world.closeWork(ref);
      const closed = await issues.get(ref);
      const cursor = await cursorNow();

      for (const state of ['new', 'ready', 'in_progress', 'in_review'] as const) await issues.reflectState(ref, { state, blocked: false });

      expect(closed.status).toBe('closed');
      expect(await issues.get(ref)).toMatchObject({ status: 'closed', closedReason: closed.closedReason, stateName: closed.stateName });
      await nothingNewSince(cursor);
    });

    it('sin camino al estado pedido, dice no_transition y no lo mueve', async (ctx) => {
      if (!issues.capabilities.transitions) return ctx.skip();
      if (!h.world.noTransition) throw new Error('con transitions, el harness tiene que dar noTransition');

      const { ref, state } = await h.world.noTransition();
      const before = await issues.get(ref);

      await expectIntegrationError(issues.reflectState(ref, { state, blocked: false }), 'no_transition');

      expect((await issues.get(ref)).stateName).toBe(before.stateName);
    });

    it('comenta una vez por clave', async () => {
      const ref = await h.world.createWork({ title: 'Comentar' });
      const first = await issues.comment(ref, 'Empiezo', 'k-1');
      const cursor = await cursorNow();

      const again = await issues.comment(ref, 'Empiezo', 'k-1');

      expect(first.connectionId).toBe(issues.connectionId);
      expect(again).toEqual(first);
      expect(await h.world.commentCount(ref)).toBe(1);
      await nothingNewSince(cursor);
    });

    it('con otra clave, es otro comentario', async () => {
      const ref = await h.world.createWork({ title: 'Comentar dos veces' });
      const first = await issues.comment(ref, 'Uno', 'k-1');

      const second = await issues.comment(ref, 'Dos', 'k-2');

      expect(second.id).not.toBe(first.id);
      expect(await h.world.commentCount(ref)).toBe(2);
    });

    it('lee los comentarios en orden, el de una persona con su autor, y también los de ronin', async () => {
      const ref = await h.world.createWork({ title: 'Conversación' });
      const author = await h.world.commentAsPerson(ref, 'Falta el total');
      await issues.comment(ref, 'Lo miro', 'k-conv');

      const comments = await issues.comments(ref);

      expect(comments.map((c) => c.body)).toEqual([expect.stringContaining('Falta el total'), expect.stringContaining('Lo miro')]);
      expect(comments[0]!.author).toBe(author);
      expect(comments[0]!.createdAt).toBeInstanceOf(Date);
      expect(comments.every((c) => c.ref.connectionId === ref.connectionId && c.ref.kind === 'comment')).toBe(true);
    });

    it('con last, trae solo los últimos', async () => {
      const ref = await h.world.createWork({ title: 'Muchos comentarios' });
      for (const body of ['Uno', 'Dos', 'Tres']) await h.world.commentAsPerson(ref, body);

      const comments = await issues.comments(ref, { last: 2 });

      expect(comments.map((c) => c.body)).toEqual([expect.stringContaining('Dos'), expect.stringContaining('Tres')]);
    });

    it('sin comentarios, trae una lista vacía; y not_found de lo que no existe', async () => {
      const ref = await h.world.createWork({ title: 'Sin comentarios' });

      expect(await issues.comments(ref)).toEqual([]);
      await expectIntegrationError(issues.comments(h.missingRef), 'not_found');
    });

    it('asigna, y asignar otra vez no escribe nada', async () => {
      const ref = await h.world.createWork({ title: 'Asignar' });
      await issues.assign(ref, h.person);
      const cursor = await cursorNow();

      await issues.assign(ref, h.person);

      expect((await issues.get(ref)).assignee?.id).toBe(h.person.id);
      await nothingNewSince(cursor);
    });

    it('desasigna', async () => {
      const ref = await h.world.createWork({ title: 'Desasignar' });
      await issues.assign(ref, h.person);

      await issues.assign(ref, null);

      expect((await issues.get(ref)).assignee).toBeNull();
    });

    it('da la línea que ata un cambio al trabajo: una para cerrarlo y otra para enlazarlo, que lo nombran', async () => {
      const ref = await h.world.createWork({ title: 'Con un cambio' });
      const { key } = await issues.get(ref);
      // Its number, for a tracker that shows it as #N in the change's own project.
      const names = (line: string) => line.includes(key) || line.includes(`#${key.split('#')[1]}`);
      const project = { repo: 'northwind/shoppingcart' };

      const closing = await issues.changeReference(ref, { closes: true, project });
      const linking = await issues.changeReference(ref, { closes: false, project });

      expect([closing, linking].every((line) => line.trim() !== '' && !line.includes('\n') && names(line))).toBe(true);
      expect(closing).not.toBe(linking);
      await expectIntegrationError(issues.changeReference(h.missingRef, { closes: true, project }), 'not_found');
    });

    it('muestra las tareas como puede, y repetirlo no escribe nada', async (ctx) => {
      if (!issues.reflectTasks || issues.capabilities.tasks === 'none') return ctx.skip();
      if (!h.world.tasks) throw new Error('si muestra tareas, el harness tiene que dar tasks');

      const ref = await h.world.createWork({ title: 'Con tareas', body: 'Lo que pidió una persona' });
      const tasks: TaskView[] = [
        { position: 1, title: 'La tabla', state: 'merged', change: null },
        { position: 2, title: 'La pantalla', state: 'in_review', change: null },
      ];
      await issues.reflectTasks(ref, tasks);
      const cursor = await cursorNow();

      await issues.reflectTasks(ref, tasks);

      // A checklist shows the title and whether it's merged, not the rest
      // of its state.
      const shown = (list: TaskView[]) =>
        issues.capabilities.tasks === 'checklist' ? list.map((t) => ({ position: t.position, title: t.title, merged: t.state === 'merged' })) : list;
      expect(shown(await h.world.tasks(ref))).toEqual(shown(tasks));
      await nothingNewSince(cursor);
    });

    it('lee las propuestas con su cursor', async (ctx) => {
      if (!issues.proposals) return ctx.skip();
      if (!h.world.propose) throw new Error('con proposals, el harness tiene que dar propose');

      const ref = await h.world.createWork({ title: 'Propuesto' });
      const before = await readAll((c) => issues.proposals!(c), null);
      await h.world.propose(ref);

      const after = await readAll((c) => issues.proposals!(c), before.next);

      expect(after.items.map((p) => p.ref.id)).toEqual([ref.id]);
      expect((await issues.proposals(after.next)).items).toEqual([]);
    });

    it('sube una imagen y da la URL con la que se muestra', async (ctx) => {
      if (!issues.uploadImage) return ctx.skip();
      if (!h.world.image) throw new Error('si sube imágenes, el harness tiene que dar image');
      const data = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

      const url = await issues.uploadImage({ name: 'despues-1.png', contentType: 'image/png', data });

      expect(url).toMatch(/^https:\/\//);
      expect(await h.world.image(url)).toEqual({ name: 'despues-1.png', contentType: 'image/png', size: data.byteLength });
    });

    it('dice rate_limited con cuándo se reinicia, y se reintenta', async () => {
      const ref = await h.world.createWork({ title: 'Límite' });
      const resetAt = await h.world.rateLimitNext();

      const error = await expectIntegrationError(issues.get(ref), 'rate_limited');

      expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
      expect(error.retryable).toBe(true);
      expect((await issues.get(ref)).title).toBe('Límite');
    });
  });
}
