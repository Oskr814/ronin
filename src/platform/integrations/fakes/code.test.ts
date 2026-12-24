import { describe, expect, it } from 'vitest';
import type { IdentityRef } from '../contract/common.js';
import { describeCodeContract } from '../contract-tests/code.js';
import { describeChangeContract, type ChangeHarness } from '../contract-tests/code-change.js';
import { FakeClock } from './common.js';
import { FakeCode, type FakeCodeOptions } from './code.js';

// The code contract against the fake, with each actor profile and without
// native auto-merge; what the dashboard reads and writes of a change (#970)
// also without anything that's only GitHub's.

const beto: IdentityRef = { id: 'u-beto', login: 'beto' };
const project = { repo: 'northwind/tienda' };

function harness(opts: FakeCodeOptions = {}): () => Promise<ChangeHarness> {
  return async () => {
    const clock = new FakeClock();
    const fake = new FakeCode({ clock, pageSize: 2, ...opts });
    fake.world.push(project, 'main');

    return {
      integration: fake,
      project,
      base: 'main',
      person: beto,
      missingRef: { connectionId: fake.connectionId, kind: 'change', id: `${project.repo}#999` },
      world: {
        push: async (branch, files) => fake.world.push(project, branch, files, { from: 'main' }),
        issue: async () => fake.world.issue(),
        failCheck: async (ref, name, log) => fake.world.setCheck(ref, name, 'failure', undefined, undefined, log),
        addRun: async (refName, run) => void fake.world.addRun(project, refName, { ...run, url: `https://ci.example.com/${refName}` }),
        tag: async (name, branch) => fake.world.tag(project, name, branch),
        mergedBy: async (ref) => fake.world.mergedBy(ref),
        outsider: async (login) => fake.world.outsider(login),
        approve: async (ref, by) => fake.world.approve(ref, by),
        requestChanges: async (ref, by) => fake.world.requestChanges(ref, by, 'Falta el test'),
        requireApprovals: async (base, count) => fake.world.requireApprovals(project, base, count),
        commentCount: async (ref) => fake.world.comments(ref).length,
        changeCount: async (branch) => fake.world.changesOf(project, branch).length,
        rateLimitNext: async () => fake.world.rateLimitNext(),
      },
    };
  };
}

const configurations: Array<[string, FakeCodeOptions]> = [
  ['con una app', {}],
  ['con una cuenta de servicio', { actor: { profile: 'service_account', identity: { id: 'u-bot', login: 'ronin-bot' } } }],
  ['con el token del dev', { actor: { profile: 'personal', identity: beto } }],
  ['sin auto-merge propio', { capabilities: { nativeAutoMerge: false } }],
];

for (const [name, opts] of configurations) {
  describeCodeContract(`falsa, ${name}`, harness(opts));
  describeChangeContract(`falsa, ${name}`, harness(opts));
}

describeChangeContract(
  'falsa, sin lo que es de GitHub',
  harness({ capabilities: { nativeAutoMerge: false, pendingReview: false, viewedFiles: false, reactions: false, ciJobs: false, publishReleases: false } }),
);

describe('FakeCode', () => {
  const setup = async (opts: FakeCodeOptions = {}) => {
    const fake = new FakeCode(opts);
    fake.world.push(project, 'main');
    fake.world.push(project, 'feature/1');
    const ref = await fake.openChange({ project, branch: 'feature/1', base: 'main', title: 'Uno', body: '' });

    return { fake, ref };
  };

  it('con el token del dev, el dev mergea con su propia cuenta', async () => {
    const { fake, ref } = await setup({ actor: { profile: 'personal', identity: beto } });

    await fake.merge(ref, beto);

    expect(fake.world.mergedBy(ref)).toEqual(beto);
  });

  it('con auto-merge, mergea a nombre de quien lo pidió cuando pasan los checks', async () => {
    const { fake, ref } = await setup();
    await fake.setAutoMerge!(ref, beto);

    fake.world.setCheck(ref, 'ci', 'success');

    expect((await fake.getChange(ref)).state).toBe('merged');
    expect(fake.world.mergedBy(ref)).toEqual(beto);
  });

  it('con auto-merge, no mergea mientras un check falla', async () => {
    const { fake, ref } = await setup();
    await fake.setAutoMerge!(ref, beto);

    fake.world.setCheck(ref, 'ci', 'failure');

    expect((await fake.getChange(ref)).state).toBe('open');
  });

  it('no mergea un cambio cerrado a mano', async () => {
    const { fake, ref } = await setup();
    fake.world.closeByHand(ref);

    const merging = fake.merge(ref, beto);

    await expect(merging).rejects.toMatchObject({ code: 'conflict' });
  });

  it('no mergea un cambio en conflicto con su base', async () => {
    const { fake, ref } = await setup();
    fake.world.setMergeable(ref, false);

    const merging = fake.merge(ref, beto);

    await expect(merging).rejects.toMatchObject({ code: 'conflict' });
  });

  it('muestra las reviews y los comentarios de las personas', async () => {
    const { fake, ref } = await setup();
    fake.world.requestChanges(ref, beto, 'Falta el test');

    fake.world.comment(ref, 'Mirá esta línea', beto, { path: 'src/a.ts', line: 3 });

    expect((await fake.getChange(ref)).reviews).toEqual([expect.objectContaining({ author: beto, state: 'changes_requested', body: 'Falta el test' })]);
    expect(fake.world.comments(ref)).toEqual([{ body: 'Mirá esta línea', author: beto, line: { path: 'src/a.ts', line: 3 } }]);
  });

  it('un cambio cerrado deja abrir otro desde la misma rama', async () => {
    const { fake, ref } = await setup();
    fake.world.closeByHand(ref);

    const reopened = await fake.openChange({ project, branch: 'feature/1', base: 'main', title: 'Uno, otra vez', body: '' });

    expect(reopened.id).not.toBe(ref.id);
    expect(fake.world.changesOf(project, 'feature/1')).toHaveLength(2);
  });
});
