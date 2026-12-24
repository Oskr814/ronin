import { expect, it } from 'vitest';
import { sameIdentity } from '../contract/common.js';
import { expectIntegrationError } from './common.js';
import type { CodeContext } from './code-change.js';

// A change's conversation and review (#970, contract/code-review.ts), part
// of the code battery (code.ts).

const FILES = { 'src/a.ts': 'uno\ndos\ntres\n' };

export function describeChangeReview({ h, open }: CodeContext): void {
  const code = () => h().integration;

  it('lee la conversación, las reviews y los hilos del diff', async () => {
    const { ref, sha } = await open({ files: FILES });
    const said = await code().commentAs(ref, h().person, '¿Y el caso vacío?');
    const onLine = await code().commentAs(ref, h().person, 'Esta línea', { path: 'src/a.ts', commitSha: sha, lines: { side: 'head', line: 2 } });
    const thread = (await code().discussion(ref)).threads[0]!;
    await code().reply(ref, thread.ref, 'Listo', null);
    await code().review(
      ref,
      { verdict: 'comment', body: 'Una mirada', comments: [{ path: 'src/a.ts', lines: { side: 'head', line: 1 }, body: 'Aquí' }] },
      null,
    );

    const { comments, reviews, threads } = await code().discussion(ref);

    expect(comments).toEqual([expect.objectContaining({ ref: said, body: '¿Y el caso vacío?', author: expect.objectContaining({ id: h().person.id }) })]);
    expect(threads.map((t) => [t.path, t.subject, t.side, t.line, t.resolved, t.outdated, t.comments.map((c) => c.body)])).toEqual([
      ['src/a.ts', 'line', 'head', 2, false, false, ['Esta línea', 'Listo']],
      ['src/a.ts', 'line', 'head', 1, false, false, ['Aquí']],
    ]);
    expect(threads[0]!.comments[0]!.ref).toEqual(onLine);
    expect(reviews.at(-1)).toMatchObject({ state: 'commented', body: 'Una mirada', commitSha: sha });
  });

  it('lee solo los hilos, y el hilo de un comentario del diff por su número', async () => {
    const { ref, sha } = await open({ files: FILES });
    const said = await code().commentAs(ref, h().person, 'En la conversación');
    const onLine = await code().commentAs(ref, h().person, 'Esta línea', { path: 'src/a.ts', commitSha: sha, lines: { side: 'head', line: 2 } });
    const number = code().commentNumber(onLine);

    const threads = await code().threads(ref);
    const byNumber = await code().threadOf(ref, code().commentRef(h().project, number!, true));
    const ofConversation = await code().threadOf(ref, said);

    expect(threads).toEqual((await code().discussion(ref)).threads);
    expect(byNumber?.ref).toEqual(threads[0]!.ref);
    expect(ofConversation).toBeNull();
    expect(code().commentRef(h().project, code().commentNumber(said)!)).toMatchObject({ connectionId: said.connectionId, kind: said.kind, id: said.id });
  });

  it('comenta un archivo entero y un rango de líneas', async () => {
    const { ref } = await open({ files: FILES });
    await code().commentAs(ref, h().person, 'Todo el archivo', { path: 'src/a.ts' });
    await code().commentAs(ref, h().person, 'Estas dos', { path: 'src/a.ts', lines: { side: 'head', line: 3, startLine: 2 } });

    const { threads } = await code().discussion(ref);

    expect(threads.map((t) => [t.subject, t.line, t.startLine])).toEqual([
      ['file', null, null],
      ['line', 3, 2],
    ]);
  });

  it('no comenta en el diff un archivo que el cambio no toca', async () => {
    const { ref } = await open({ files: FILES });

    await expectIntegrationError(code().commentAs(ref, h().person, 'Aquí', { path: 'src/otro.ts', lines: { side: 'head', line: 1 } }), 'invalid');
  });

  it('un hilo cuyo código cambió queda desactualizado, con la línea donde se escribió', async () => {
    const { ref, branch } = await open({ files: FILES });
    await code().commentAs(ref, h().person, 'Ojo', { path: 'src/a.ts', lines: { side: 'head', line: 2 } });
    await h().world.push(branch, { 'src/a.ts': 'uno\nDOS\ntres\n' });

    const [thread] = (await code().discussion(ref)).threads;

    expect(thread).toMatchObject({ outdated: true, line: null, originalLine: 2 });
  });

  it('resuelve un hilo y lo reabre, y resolverlo otra vez no hace nada', async () => {
    const { ref } = await open({ files: FILES });
    await code().commentAs(ref, h().person, 'Ojo', { path: 'src/a.ts', lines: { side: 'head', line: 1 } });
    const thread = (await code().discussion(ref)).threads[0]!.ref;

    await code().resolveThread(ref, thread, true, h().person);
    await code().resolveThread(ref, thread, true, h().person);
    const resolved = (await code().discussion(ref)).threads[0]!.resolved;
    await code().resolveThread(ref, thread, false, null);

    expect(resolved).toBe(true);
    expect((await code().discussion(ref)).threads[0]!.resolved).toBe(false);
  });

  it('aprueba y pide cambios solo una persona', async (ctx) => {
    const { ref } = await open();

    await expectIntegrationError(code().review(ref, { verdict: 'approve', body: '' }, null), 'forbidden');
    if (code().actor.distinctActor && code().actor.identity) {
      await expectIntegrationError(code().review(ref, { verdict: 'request_changes', body: 'No' }, code().actor.identity), 'forbidden');
    }
    // With the dev's own token the change is theirs: approving it is the host's to allow.
    if (sameIdentity(code().actor.identity, h().person)) return ctx.skip();

    await code().review(ref, { verdict: 'approve', body: 'Bien' }, h().person);

    expect((await code().getChange(ref)).reviews).toEqual([
      expect.objectContaining({ state: 'approved', author: expect.objectContaining({ id: h().person.id }) }),
    ]);
  });

  it('cierra un cambio sin mergearlo, y cerrarlo otra vez no hace nada', async () => {
    const { ref } = await open();

    await code().closeChange(ref, h().person);
    await code().closeChange(ref, null);

    expect((await code().getChange(ref)).state).toBe('closed');
  });

  it('no cierra un cambio mergeado', async () => {
    const { ref } = await open();
    await h().world.approve(ref, h().person);
    await code().merge(ref, h().person);

    await expectIntegrationError(code().closeChange(ref, h().person), 'conflict');
  });

  it('pide la review a alguien, una vez, y no de un cambio cerrado', async (ctx) => {
    const login = h().person.login;
    // Nobody reviews their own: with the dev's token the change is theirs.
    if (!code().requestReview || !login || sameIdentity(code().actor.identity, h().person)) return ctx.skip();
    const { ref } = await open();

    await code().requestReview!(ref, [login], null);
    const waiting = await code().requestReview!(ref, [login], null);
    await code().closeChange(ref, null);

    expect(waiting).toEqual([login]);
    await expectIntegrationError(code().requestReview!(ref, [login], null), 'conflict');
  });

  it('no pide la review a quien no tiene acceso', async (ctx) => {
    if (!code().requestReview) return ctx.skip();
    const { ref } = await open();
    await h().world.outsider('persona-de-fuera');

    await expectIntegrationError(code().requestReview!(ref, ['persona-de-fuera'], null), 'invalid');
  });

  it('dice not_found por un hilo que no existe', async () => {
    const { ref } = await open();
    const missing = { connectionId: code().connectionId, kind: 'thread', id: 'no-existe' };

    await expectIntegrationError(code().reply(ref, missing, 'Hola', null), 'not_found');
  });
}
