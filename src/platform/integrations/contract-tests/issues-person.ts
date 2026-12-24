import { beforeEach, describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import type { IssuesIntegration } from '../contract/issues.js';
import { expectIntegrationError } from './common.js';
import type { IssuesHarness } from './issues.js';

// What a person writes on the tracker (#970, the issues contract's
// createAs, commentAs and close), against the same harness as the issues
// battery (issues.ts). Who the tracker shows as the author is checked
// where the harness can tell: the person `as` names with
// capabilities.personWrites, the connection's account without it or with null.

export interface IssuesAuthors {
  // The account id the tracker shows as who created it, or wrote the comment.
  work(ref: ExternalRef): Promise<string | null>;
  comment(work: ExternalRef, comment: ExternalRef): Promise<string | null>;
}

export interface IssuesPersonHarness extends IssuesHarness {
  authors?: IssuesAuthors;
}

export function describeIssuesPersonContract(name: string, makeHarness: () => Promise<IssuesPersonHarness>): void {
  describe(`contrato de issues, lo que escribe una persona: ${name}`, () => {
    let h: IssuesPersonHarness;
    let issues: IssuesIntegration;

    beforeEach(async () => {
      h = await makeHarness();
      issues = h.integration;
    });

    // Who writes as `as`: the person with personWrites; if not, the connection.
    const writerOf = (as: 'person' | null) => (as && issues.capabilities.personWrites ? h.person.id : (issues.actor.identity?.id ?? null));

    it('crea un issue a nombre de la persona, sin la marca de una clave', async () => {
      const made = await issues.createAs({ title: 'Exportar pedidos', body: 'Con su fecha.', project: h.project }, h.person);

      const read = await issues.get(made.ref);

      expect(read).toMatchObject({ title: 'Exportar pedidos', body: 'Con su fecha.', status: 'open' });
      expect(read.body).not.toContain('ronin:key');
      if (h.authors) expect(await h.authors.work(made.ref)).toBe(writerOf('person'));
    });

    it('con null, crea el issue con la cuenta de la conexión', async () => {
      const made = await issues.createAs({ title: 'Exportar cupones', body: '', project: h.project }, null);

      expect(made.title).toBe('Exportar cupones');
      if (h.authors) expect(await h.authors.work(made.ref)).toBe(writerOf(null));
    });

    it('comenta a nombre de la persona, y cada comentario es uno nuevo', async () => {
      const ref = await h.world.createWork({ title: 'Uno' });

      const first = await issues.commentAs(ref, 'Lo reviso hoy.', h.person);
      const second = await issues.commentAs(ref, 'Lo reviso hoy.', h.person);

      expect(first.id).not.toBe(second.id);
      expect(await h.world.commentCount(ref)).toBe(2);
      const last = (await issues.comments(ref)).at(-1)!;
      expect(last.body).toBe('Lo reviso hoy.');
      if (h.authors) expect(await h.authors.comment(ref, first)).toBe(writerOf('person'));
    });

    it('con null, comenta con la cuenta de la conexión', async () => {
      const ref = await h.world.createWork({ title: 'Uno' });

      const comment = await issues.commentAs(ref, 'Visto.', null);

      if (h.authors) expect(await h.authors.comment(ref, comment)).toBe(writerOf(null));
      expect(await h.world.commentCount(ref)).toBe(1);
    });

    it('cambia el título o la descripción, y lo que no se dice queda igual', async (ctx) => {
      if (!issues.editAs) return ctx.skip();

      const { ref } = await issues.create({ title: 'Uno', body: 'Antes.', project: h.project }, 'k-edit');

      await issues.editAs(ref, { title: 'Dos' }, h.person);
      const titled = await issues.get(ref);
      await issues.editAs(ref, { body: 'Después.' }, h.person);
      const again = await issues.create({ title: 'Uno', body: 'Antes.', project: h.project }, 'k-edit');

      expect(titled).toMatchObject({ title: 'Dos' });
      expect(titled.body).toContain('Antes.');
      expect((await issues.get(ref)).body).toContain('Después.');
      expect(again.ref.id).toBe(ref.id);
    });

    it('cierra como completado; otra vez, no hace nada y dice false', async () => {
      const ref = await h.world.createWork({ title: 'Uno' });

      const closed = await issues.close(ref, 'completed', h.person);
      const again = await issues.close(ref, 'completed', h.person);

      expect([closed, again]).toEqual([true, false]);
      expect(await issues.get(ref)).toMatchObject({ status: 'closed', closedReason: 'completed' });
    });

    it('cierra como no planeado', async () => {
      const ref = await h.world.createWork({ title: 'Uno' });

      const closed = await issues.close(ref, 'not_planned', null);

      expect(closed).toBe(true);
      expect(await issues.get(ref)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    });

    it('uno que una persona ya cerró en el tracker queda como está', async () => {
      const ref = await h.world.createWork({ title: 'Uno' });
      await h.world.closeWork(ref);

      const closed = await issues.close(ref, 'not_planned', h.person);

      expect(closed).toBe(false);
      expect((await issues.get(ref)).closedReason).toBe('completed');
    });

    it('un issue que no existe es not_found al comentar y al cerrar', async () => {
      await expectIntegrationError(issues.commentAs(h.missingRef, 'Hola', h.person), 'not_found');
      await expectIntegrationError(issues.close(h.missingRef, 'completed', h.person), 'not_found');
    });
  });
}
