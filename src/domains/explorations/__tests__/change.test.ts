import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { fakeRepoCode } from './fake-code.js';

// The exploration PR in the repo's code integration (#970), against the
// fake one: what the tick reads and ronin writes with the connection's
// account, and what a person writes from the dashboard as themselves.

const REPO = 'acme/product';
const BRANCH = 'ronin/exploration/2026-10-14';
const FINDING = 'docs/exploration/backoffice/findings/F-0017-x.md';
const OSKR: IdentityRef = { id: '814', login: 'oskr814' };
const ANA: IdentityRef = { id: '22', login: 'ana' };
const RONIN: IdentityRef = { id: 'ronin-app', login: 'ronin-agent' };

const world = vi.hoisted(() => ({ repo: null as unknown, people: new Map<string, IdentityRef>() }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'acme/product' }) }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => world.repo,
  personIdentity: async (login: string) => {
    const person = world.people.get(login);
    if (!person) throw new Error('sin cuenta');

    return person;
  },
}));

vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' } }));

const change = await import('../change.js');

let repo = fakeRepoCode(REPO, { actor: { profile: 'app', identity: RONIN } });

// The exploration PR, opened by ronin on its branch with one finding.
async function openPr(): Promise<number> {
  repo.code.world.push(repo.project, 'main', { 'README.md': 'hola' });
  repo.code.world.push(repo.project, BRANCH, { [FINDING]: '# F-0017' }, { from: 'main' });

  return change.openExplorationChange({ branch: BRANCH, base: 'main', title: 'Exploración de ronin desde 2026-10-14', body: 'el resumen' });
}

beforeEach(() => {
  repo = fakeRepoCode(REPO, { actor: { profile: 'app', identity: RONIN } });
  Object.assign(world, { repo, people: new Map([['oskr814', OSKR]]) });
});

describe('the exploration PR', () => {
  it('opens it ready for review and finds it by its branch or its prefix', async () => {
    const number = await openPr();

    const [byBranch] = await change.openExplorationChanges({ branch: BRANCH });
    const byPrefix = await change.openExplorationChanges({ branchPrefix: 'ronin/exploration/' });
    const other = await change.openExplorationChanges({ branch: 'ronin/exploration/2026-10-01' });

    expect(byBranch).toEqual({ number, branch: BRANCH, draft: false, approved: false, body: 'el resumen' });
    expect(byPrefix.map((c) => c.number)).toEqual([number]);
    expect(other).toEqual([]);
  });

  it('refreshes its body only when it says something else, and marks a draft ready', async () => {
    const number = await openPr();
    const ref = repo.change(number);
    await repo.code.updateChange(ref, { draft: true });
    const [open] = await change.openExplorationChanges({ branch: BRANCH });

    await change.setExplorationBody(open!, 'el resumen');
    await change.setExplorationBody(open!, 'otro resumen');
    await change.markExplorationReady(number);

    const now = await repo.code.getChange(ref);
    expect(now.body).toBe('otro resumen');
    expect(now.draft).toBe(false);
  });

  it("signs its body when ronin writes with the dev's own account", async () => {
    repo = fakeRepoCode(REPO, { actor: { profile: 'personal', identity: RONIN } });
    world.repo = repo;

    const number = await openPr();

    expect((await repo.code.getChange(repo.change(number))).body).toBe('el resumen\n\n---\n🤖 ronin, a pedido de @ronin-agent');
  });
});

describe('its comments', () => {
  it('reads the threads on the files, a reply pointing at the first comment', async () => {
    const number = await openPr();
    const ref = repo.change(number);
    const first = await repo.code.commentAs(ref, OSKR, 'el botón está corrido', { path: FINDING });
    const thread = (await repo.code.discussion(ref)).threads[0]!.ref;
    await repo.code.reply(ref, thread, 'Lo corrijo', null);
    await repo.code.reactions!.react(ref, first, 'eyes');

    const comments = await change.fileComments(number);

    expect(comments).toHaveLength(2);
    expect(comments[0]).toMatchObject({ path: FINDING, body: 'el botón está corrido', authorLogin: 'oskr814', reactionsEyes: 1 });
    expect(comments[0]!.inReplyToId).toBeUndefined();
    expect(comments[1]).toMatchObject({ path: FINDING, body: 'Lo corrijo', authorLogin: 'ronin-agent', inReplyToId: comments[0]!.id });
    expect(comments[1]!.id).toBeGreaterThan(comments[0]!.id);
  });

  it('reads the conversation as comments of the PR', async () => {
    const number = await openPr();
    repo.code.world.comment(repo.change(number), '@ronin-agent los de mobile no', ANA);

    const comments = await change.generalComments(number);

    expect(comments).toEqual([expect.objectContaining({ kind: 'issue', body: '@ronin-agent los de mobile no', authorLogin: 'ana', reactionsEyes: 0 })]);
  });

  it('says who approved it, ronin left out', async () => {
    const number = await openPr();
    const ref = repo.change(number);
    repo.code.world.approve(ref, OSKR);
    repo.code.world.approve(ref, { id: '9', login: 'ronin-agent' });
    repo.code.world.requestChanges(ref, ANA, 'falta algo');

    const logins = await change.approvers(number);

    expect(logins).toEqual(['oskr814']);
  });

  it("counts each reviewer's last decision: one who approved and then asked for changes isn't an approver", async () => {
    const number = await openPr();
    const ref = repo.change(number);
    const LUIS: IdentityRef = { id: '31', login: 'luis' };
    repo.code.world.approve(ref, ANA);
    repo.code.world.requestChanges(ref, LUIS, 'falta el caso vacío');
    repo.code.world.approve(ref, OSKR);
    repo.code.world.requestChanges(ref, ANA, 'mejor no');
    repo.code.world.approve(ref, LUIS);

    const logins = await change.approvers(number);

    expect(logins).toEqual(['oskr814', 'luis']);
  });
});

describe('merging it', () => {
  it('merges an approved one with the connection account', async () => {
    const number = await openPr();
    const ref = repo.change(number);
    repo.code.world.requireApprovals(repo.project, 'main', 1);
    repo.code.world.approve(ref, OSKR);

    const [open] = await change.openExplorationChanges({ branch: BRANCH });
    await change.mergeApproved(number);

    expect(open!.approved).toBe(true);
    expect((await repo.code.getChange(ref)).state).toBe('merged');
    expect(repo.code.world.mergedBy(ref)).toEqual(RONIN);
  });

  it('refuses one that is no longer approved', async () => {
    const number = await openPr();
    repo.code.world.requireApprovals(repo.project, 'main', 1);

    const merging = change.mergeApproved(number);

    await expect(merging).rejects.toThrow('no se mergea el pull request');
    expect((await repo.code.getChange(repo.change(number))).state).toBe('open');
  });
});

describe('what a person writes from the dashboard', () => {
  it('comments on a finding file and on the PR as themselves', async () => {
    const number = await openPr();

    const onFile = await change.commentOnFileAs('oskr814', REPO, number, FINDING, 'Rechazo esta ficha: no pasa');
    const general = await change.commentOnChangeAs('oskr814', REPO, number, '@ronin-agent los de mobile');

    const { threads, comments } = await repo.code.discussion(repo.change(number));
    expect(onFile.url).toBeTruthy();
    expect(general.url).toBeTruthy();
    expect(threads[0]).toMatchObject({ path: FINDING, subject: 'file' });
    expect(threads[0]!.comments[0]).toMatchObject({ author: OSKR, body: 'Rechazo esta ficha: no pasa' });
    expect(comments[0]).toMatchObject({ author: OSKR, body: '@ronin-agent los de mobile' });
  });

  it('approves as themselves, never as the connection', async () => {
    const number = await openPr();
    world.people.set('ronin', RONIN);

    await change.approveAs('oskr814', REPO, number, 'las de catálogos primero');
    const asRonin = change.approveAs('ronin', REPO, number);

    await expect(asRonin).rejects.toBeInstanceOf(IntegrationError);
    const { reviews } = await repo.code.discussion(repo.change(number));
    expect(reviews).toEqual([expect.objectContaining({ author: OSKR, state: 'approved', body: 'las de catálogos primero' })]);
  });
});
