import { describe, expect, it } from 'vitest';
import { decideActions, refusalOf, type ActionPerson } from '../actions/decide.js';
import type { Discussion } from '../types.js';

// What a person decides on a pull request, in the item's list (#1081).

const PERSON = { id: 'u-persona', login: 'persona' };
const RONIN = { id: 'u-ronin', login: 'ronin-agent' };
// In a team, ronin writes with its own account; in a personal install, with the person's.
const TEAM: ActionPerson = { can: true, identity: PERSON, ronin: RONIN };
const PERSONAL: ActionPerson = { can: true, identity: PERSON, ronin: PERSON };

const pr = (over: Partial<Discussion> = {}): Discussion => ({
  number: 27,
  title: '',
  body: '',
  author: 'ronin-agent',
  authorRef: RONIN,
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  comments: [],
  mergeable: 'MERGEABLE',
  headRefName: 'ronin/12/slice-1',
  ...over,
});
const thread = (isResolved: boolean) => ({ path: 'a.ts', line: 1, isResolved, isOutdated: false, url: '', comments: [] });
const ids = (over: Partial<Discussion> = {}, person = TEAM, exploration = false) => decideActions(pr(over), person, exploration).map((a) => a.id);

describe('decideActions', () => {
  it("offers approving, asking for changes and closing on someone else's, ronin's included", () => {
    const actions = decideActions(pr(), TEAM);

    expect(actions.map((a) => a.id)).toEqual(['approve', 'request-changes', 'close-pr', 'to-draft', 'edit-pr']);
    expect(actions.every((a) => a.target === 27 && a.preview === '')).toBe(true);
  });

  it('says that approving asks for the merge, but not with conflicts', () => {
    const [clean] = decideActions(pr(), TEAM);
    const [conflicting] = decideActions(pr({ mergeable: 'CONFLICTING' }), TEAM);

    expect(clean.help).toContain('ronin lo mergea cuando pasen los checks');
    expect(conflicting.help).not.toContain('lo mergea');
  });

  it("offers no verdict on one's own, but approving it where ronin writes with the same account (#658)", () => {
    expect(ids({ authorRef: PERSON })).toEqual(['close-pr', 'to-draft', 'edit-pr']);
    expect(ids({ authorRef: PERSON }, PERSONAL)).toEqual(['approve', 'close-pr', 'to-draft', 'edit-pr']);
  });

  it('offers resolving while a thread is open, on a draft too', () => {
    expect(ids({ isDraft: true, threads: [thread(true), thread(false)] })).toEqual(['to-ready', 'edit-pr', 'resolve-thread', 'reply-comment']);
    expect(ids({ isDraft: true, threads: [thread(true)] })).toEqual(['to-ready', 'edit-pr', 'reply-comment']);
  });

  it('offers answering from the chat while there is a comment, a review with words or a thread (#1080)', () => {
    const comment = { author: 'ana-qa', body: 'Falta el test.', createdAt: '', url: '', id: '31' };
    const review = (body: string) => ({ author: 'eva-dev', body, state: 'COMMENTED', submittedAt: '', id: 'review:5' });

    expect(ids({ comments: [comment] })).toContain('reply-comment');
    expect(ids({ reviews: [review('Revisa los nombres.')] })).toContain('reply-comment');
    expect(ids({ reviews: [review('')] })).not.toContain('reply-comment');
    expect(refusalOf('reply-comment', pr(), TEAM)).toBe('El pull request no tiene comentarios que responder.');
  });

  it('offers nothing on one that is closed, nor a decision on an exploration, which has its own', () => {
    expect(ids({ state: 'MERGED', threads: [thread(false)] })).toEqual([]);
    expect(ids({ threads: [thread(false)] }, TEAM, true)).toEqual(['resolve-thread', 'reply-comment']);
    expect(decideActions(undefined, TEAM)).toEqual([]);
  });

  it('offers them to someone without an account connected: running one asks for it', () => {
    expect(ids({}, { can: true, identity: null, ronin: RONIN })).toEqual(['approve', 'request-changes', 'close-pr', 'to-draft', 'edit-pr']);
  });
});

describe('refusalOf', () => {
  it('says why a draft or an exploration does not change its state (#1198)', () => {
    expect(refusalOf('to-draft', pr({ isDraft: true }), TEAM)).toBe('El pull request ya es un borrador.');
    expect(refusalOf('to-ready', pr(), TEAM)).toBe('El pull request ya está listo para review.');
    expect(refusalOf('edit-pr', pr(), TEAM, true)).toBe('El pull request de una exploración lo escribe ronin.');
  });

  it('says why it is not offered, and nothing when it is', () => {
    expect(refusalOf('approve', pr(), TEAM)).toBeNull();
    expect(refusalOf('approve', pr({ state: 'CLOSED' }), TEAM)).toBe('El pull request ya no está abierto.');
    expect(refusalOf('close-pr', pr({ isDraft: true }), TEAM)).toBe('El pull request todavía es un borrador.');
    expect(refusalOf('approve', pr({ authorRef: PERSON }), TEAM)).toBe('No puedes aprobar tu propio pull request.');
    expect(refusalOf('request-changes', pr({ authorRef: PERSON }), PERSONAL)).toBe('No puedes pedir cambios en tu propio pull request.');
  });

  it("doesn't offer approving one already approved, unless someone asks for changes (#1170)", () => {
    const approved = { author: 'eva-dev', state: 'APPROVED' as const };
    const changes = { author: 'ana-qa', state: 'CHANGES_REQUESTED' as const };

    expect(ids({ reviewDecision: 'APPROVED' })).toEqual(['request-changes', 'close-pr', 'to-draft', 'edit-pr']);
    expect(ids({ decisions: [approved] })).toEqual(['request-changes', 'close-pr', 'to-draft', 'edit-pr']);
    expect(ids({ decisions: [approved, changes] })).toContain('approve');
    expect(ids({ reviewDecision: 'REVIEW_REQUIRED', decisions: [approved] })).toContain('approve');
    expect(refusalOf('approve', pr({ reviewDecision: 'APPROVED' }), TEAM)).toBe('El pull request ya está aprobado.');
  });

  it("says what merging waits for, and offers it once ready, on one's own too", () => {
    const waiting = { ready: false, why: 'Todavía no se puede mergear. Falta: que terminen los checks.' };
    const ready = { ready: true, why: null };

    expect(refusalOf('merge', pr(), TEAM, false, waiting)).toBe(waiting.why);
    expect(refusalOf('merge', pr(), TEAM)).toBe('Todavía no se sabe si el pull request está listo para mergear.');
    expect(refusalOf('merge', pr({ authorRef: PERSON }), TEAM, false, ready)).toBeNull();
  });
});
