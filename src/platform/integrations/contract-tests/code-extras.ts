import { expect, it } from 'vitest';
import { sameIdentity } from '../contract/common.js';
import { expectIntegrationError } from './common.js';
import type { CodeContext } from './code-change.js';

// What only some code hosts have (#970: contract/code-review.ts,
// contract/code-ci.ts), each iff its capability. Part of the code battery
// (code.ts).

const FILES = { 'src/a.ts': 'uno\ndos\ntres\n', 'src/b.ts': 'b\n' };

export function describeCodeExtras({ h, open }: CodeContext): void {
  const code = () => h().integration;

  it('tiene cada parte opcional si y solo si tiene su capacidad', () => {
    const caps = code().capabilities;

    expect({
      pendingReviews: code().pendingReviews !== undefined,
      viewed: code().viewed !== undefined,
      reactions: code().reactions !== undefined,
      ci: code().ci !== undefined,
      releasePublishing: code().releasePublishing !== undefined,
    }).toEqual({
      pendingReviews: caps.pendingReview,
      viewed: caps.viewedFiles,
      reactions: caps.reactions,
      ci: caps.ciJobs,
      releasePublishing: caps.publishReleases,
    });
  });

  it('una revisión pendiente es solo de quien la escribe hasta que la manda', async (ctx) => {
    const pending = code().pendingReviews;
    if (!pending) return ctx.skip();

    const { ref, sha } = await open({ files: FILES });
    await code().commentAs(ref, h().person, 'Ya enviado', { path: 'src/b.ts', lines: { side: 'head', line: 1 } });
    const sent = (await code().discussion(ref)).threads[0]!.ref;
    const first = await pending.addPendingComment(ref, h().person, { path: 'src/a.ts', commitSha: sha, lines: { side: 'head', line: 2 } }, 'Borrador');
    await pending.addPendingReply(ref, sent, h().person, 'Respuesta en borrador');
    await pending.editPendingComment(ref, first, h().person, 'Borrador, corregido');
    const hidden = await code().discussion(ref);

    const review = await pending.pendingReview(ref, h().person);

    expect(hidden.threads.map((t) => t.comments.map((c) => c.body))).toEqual([['Ya enviado']]);
    expect(review?.threads.map((t) => [t.path, t.isNew, t.comments.map((c) => c.body)])).toEqual([
      ['src/b.ts', false, ['Respuesta en borrador']],
      ['src/a.ts', true, ['Borrador, corregido']],
    ]);
  });

  it('manda la revisión pendiente, y después no queda ninguna', async (ctx) => {
    const pending = code().pendingReviews;
    if (!pending) return ctx.skip();

    const { ref } = await open({ files: FILES });
    const gone = await pending.addPendingComment(ref, h().person, { path: 'src/a.ts', lines: { side: 'head', line: 1 } }, 'Se borra');
    await pending.addPendingComment(ref, h().person, { path: 'src/a.ts', lines: { side: 'head', line: 3 } }, 'Se manda');
    await pending.deletePendingComment(ref, gone, h().person);

    await pending.submitPendingReview(ref, h().person, 'comment', 'Mi revisión');

    const { threads, reviews } = await code().discussion(ref);
    expect(threads.flatMap((t) => t.comments.map((c) => c.body))).toEqual(['Se manda']);
    expect(reviews.at(-1)).toMatchObject({ state: 'commented', body: 'Mi revisión' });
    expect(await pending.pendingReview(ref, h().person)).toBeNull();
    await expectIntegrationError(pending.submitPendingReview(ref, h().person, 'comment', ''), 'not_found');
  });

  it('descarta la revisión pendiente sin dejar nada', async (ctx) => {
    const pending = code().pendingReviews;
    if (!pending) return ctx.skip();

    const { ref } = await open({ files: FILES });
    await pending.addPendingComment(ref, h().person, { path: 'src/a.ts' }, 'Sobre el archivo');

    await pending.discardPendingReview(ref, h().person);
    await pending.discardPendingReview(ref, h().person);

    expect(await pending.pendingReview(ref, h().person)).toBeNull();
    expect((await code().discussion(ref)).threads).toEqual([]);
  });

  it('una revisión pendiente no se aprueba con la cuenta de la integración', async (ctx) => {
    const pending = code().pendingReviews;
    const identity = code().actor.identity;
    if (!pending || !identity || !code().actor.distinctActor) return ctx.skip();

    const { ref } = await open({ files: FILES });
    await pending.addPendingComment(ref, identity, { path: 'src/a.ts' }, 'De ronin');

    await expectIntegrationError(pending.submitPendingReview(ref, identity, 'approve', ''), 'forbidden');
  });

  it('marca archivos como vistos, y uno que cambió vuelve a no visto', async (ctx) => {
    const viewed = code().viewed;
    if (!viewed) return ctx.skip();

    const { ref, branch } = await open({ files: FILES });
    await viewed.setFileViewed(ref, h().person, 'src/a.ts', true);
    await viewed.setFileViewed(ref, h().person, 'src/b.ts', true);
    const both = await viewed.viewedFiles(ref, h().person);
    await viewed.setFileViewed(ref, h().person, 'src/b.ts', false);

    await h().world.push(branch, { 'src/a.ts': 'otro\n' });

    expect([...both].sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(await viewed.viewedFiles(ref, h().person)).toEqual([]);
  });

  it('reacciona a un comentario una sola vez por reacción, también con solo el proyecto', async (ctx) => {
    const reactions = code().reactions;
    const identity = code().actor.identity;
    if (!reactions || !identity) return ctx.skip();

    const { ref } = await open();
    const comment = await code().commentAs(ref, h().person, '@ronin, ¿lo ves?');

    await reactions.react(ref, comment, 'eyes');
    await reactions.react(h().project, comment, 'eyes');

    expect((await reactions.reactionsOf(h().project, comment)).map((r) => [r.content, sameIdentity(r.by, identity)])).toEqual([['eyes', true]]);
    expect((await code().discussion(ref)).comments[0]!.reactions).toEqual({ eyes: 1 });
  });

  it('da los checks fallidos con su log, y los vuelve a correr', async (ctx) => {
    const ci = code().ci;
    if (!ci) return ctx.skip();

    const { ref } = await open();
    await h().world.failCheck(ref, 'test', 'Error: falta el caso vacío');
    await h().world.failCheck(ref, 'ronin/review', '');

    const failed = await ci.failedChecks(ref, { skip: (name) => name.startsWith('ronin/') });
    const again = await ci.rerunFailedChecks(ref, h().person);

    expect(failed.map((c) => [c.name, c.outOfMinutes])).toEqual([['test', false]]);
    expect(failed[0]!.log).toContain('falta el caso vacío');
    expect(again).toBeGreaterThanOrEqual(1);
    expect((await code().getChange(ref)).checks.find((c) => c.name === 'test')?.state).toBe('pending');
  });

  it('da las corridas del CI de un tag', async (ctx) => {
    const ci = code().ci;
    if (!ci) return ctx.skip();

    const sha = await h().world.push(h().base);
    await h().world.tag('v1.2.0', h().base);
    await h().world.addRun('v1.2.0', { name: 'Desplegar', state: 'success', event: 'push', headSha: sha });

    const runs = await ci.runsOf(h().project, 'v1.2.0');

    expect(runs.map((r) => [r.name, r.state, r.headSha])).toEqual([['Desplegar', 'success', sha]]);
  });

  it('publica un release de un tag una sola vez, y no de uno que no existe', async (ctx) => {
    const releases = code().releasePublishing;
    if (!releases) return ctx.skip();

    await h().world.push(h().base);
    await h().world.tag('v2.0.0', h().base);
    const release = { tag: 'v2.0.0', title: 'v2.0.0', notes: 'Lo nuevo', prerelease: false };

    const first = await releases.publishRelease(h().project, release);
    const again = await releases.publishRelease(h().project, release);

    expect(again).toEqual(first);
    expect((await code().releases?.(h().project, new Date(0)))?.map((r) => [r.tag, r.name, r.url])).toEqual([['v2.0.0', 'v2.0.0', first.url]]);
    await expectIntegrationError(releases.publishRelease(h().project, { ...release, tag: 'v9.9.9' }), 'invalid');
  });

  it('lee los releases, el más nuevo primero, hasta los que se piden', async (ctx) => {
    const releases = code().releasePublishing;
    if (!releases || !code().releases) return ctx.skip();

    await h().world.push(h().base);
    for (const tag of ['v1', 'v2', 'v3']) {
      await h().world.tag(tag, h().base);
      await releases.publishRelease(h().project, { tag, title: `Versión ${tag}`, notes: '', prerelease: false });
    }

    const last = await code().releases!(h().project, new Date(0), { first: 2 });

    expect(last.map((r) => [r.tag, r.name])).toEqual([
      ['v3', 'Versión v3'],
      ['v2', 'Versión v2'],
    ]);
  });
}
