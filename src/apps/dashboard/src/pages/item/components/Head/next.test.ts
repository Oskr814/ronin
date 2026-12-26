import { describe, expect, it } from 'vitest';
import type { ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { headActionsOf, type HeadAction } from './next.js';

// Which step the head's button has, and what stays in Acciones.

const action = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  label: id,
  help: '',
  command: id,
  preview: '',
  place: 'menu',
  confirm: true,
  ...over,
});
const page = (ids: Array<string | ReturnType<typeof action>>, item: Record<string, unknown> = {}) =>
  ({
    item: { id: 'acme/tienda#42', kind: 'pr', number: 42, status: 'waiting', ...item },
    doc: 'pr',
    detail: { data: { actions: ids.map((a) => (typeof a === 'string' ? action(a) : a)) } },
  }) as unknown as ItemPage;
const of = (v: ItemPage, over: { can?: boolean; importing?: boolean; own?: HeadAction[] } = {}) => {
  const { next, rest } = headActionsOf(v, { can: true, importing: false, own: [], ...over });

  return { next: next?.label ?? null, rest: rest.map((a) => a.id) };
};

describe("the head's next step", () => {
  it('is deciding the pull request, with asking for changes in Acciones', () => {
    const shown = of(page([action('approve', { place: 'head' }), action('request-changes', { place: 'head' }), 'merge', 'refresh']));

    expect(shown).toEqual({ next: 'approve', rest: ['request-changes', 'merge', 'refresh'] });
  });

  it("leaves what is asked in the chat or on the preview's chip out of Acciones", () => {
    // Arrange
    const upToDate = action('resolve-conflicts', { primary: false });
    const conflicts = action('resolve-conflicts', { primary: true });
    const rebuild = action('preview', { rebuilds: { current: true } });

    // Act
    const up = of(page(['approve', upToDate, 'preview-data', rebuild, 'preview-stop', 'auto-merge-off', 'pause-work', 'refresh']));
    const down = of(page(['approve', 'preview', 'refresh']));
    const running = of(page([conflicts, 'refresh'], { status: 'running' }));

    // Assert
    expect(up.rest).toEqual(['auto-merge-off', 'pause-work', 'refresh']);
    expect(down.rest).toEqual(['preview', 'refresh']);
    expect(running).toEqual({ next: null, rest: ['resolve-conflicts', 'refresh'] });
  });

  it('is what holds the item first: the pause, then the block, then the conflicts', () => {
    // Arrange
    const conflicts = action('resolve-conflicts', { primary: true });
    const approve = action('approve', { place: 'head' });

    // Act
    const paused = of(page(['unblock', 'resume-work', conflicts, approve]));
    const blocked = of(page(['unblock', conflicts, approve]));
    const conflicting = of(page([conflicts, approve]));

    // Assert
    expect(paused.next).toBe('resume-work');
    expect(blocked.next).toBe('unblock');
    expect(conflicting.next).toBe('Resolver conflictos');
  });

  it('is not bringing the base when there are no conflicts', () => {
    expect(of(page([action('resolve-conflicts', { primary: false }), 'merge']))).toEqual({ next: 'merge', rest: [] });
  });

  it('is finishing the review once there are comments to send', () => {
    const own = [{ id: 'review', label: 'Terminar revisión (2)', help: '' }];

    expect(of(page([action('approve', { place: 'head' })]), { own })).toEqual({ next: 'Terminar revisión (2)', rest: ['approve'] });
  });

  it('is none while an agent works on it, with everything in Acciones', () => {
    const shown = of(page([action('approve', { place: 'head' }), 'merge', 'cancel-run'], { status: 'running' }));

    expect(shown).toEqual({ next: null, rest: ['approve', 'merge', 'cancel-run'] });
  });

  it('says what a person did, on what waits for someone to do it', () => {
    expect(of(page(['unblock'], { status: 'blocked', block: { waitingFor: 'task' } })).next).toBe('Marcar como hecho');
  });

  it('leaves Delegar in Acciones on what has to be imported first', () => {
    expect(of(page(['assign']), { importing: true })).toEqual({ next: null, rest: ['assign'] });
  });

  it('never is what ends the item, which goes last', () => {
    expect(of(page(['close-issue', 'spike', 'refresh']))).toEqual({ next: null, rest: ['spike', 'refresh', 'close-issue'] });
  });

  it('offers nothing of the list to who cannot act', () => {
    expect(of(page(['assign', 'refresh']), { can: false })).toEqual({ next: null, rest: [] });
  });
});
