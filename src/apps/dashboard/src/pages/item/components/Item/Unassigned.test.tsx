// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { Unassigned } from './Unassigned.js';

afterEach(() => {
  cleanup();
  resetShell();
});

function show(unassigned: SnapshotItem['unassigned']) {
  const read = itemRead({ item: { unassigned } });
  const shell = testShell();
  const item = read.snap.items.find((i) => i.id === read.id)!;
  const { container } = showPage(<Unassigned item={item} />, { shell, snap: { ...read.snap, me: 'ana' }, data: read.data });

  return { container, shell };
}

describe('the notice of an issue without its assignee (#1371)', () => {
  it('sends its responsible to say who they are in the tracker', () => {
    const { container, shell } = show({ tracker: 'JIRA', reason: 'unknown', responsible: { login: 'Ana', name: 'Ana' } });

    fireEvent.click(screen.getByText('Abrir Perfil'));

    expect(container.textContent).toContain('Sin asignar en JIRA. Falta indicar quién eres en JIRA.');
    expect(shell.openSettings).toHaveBeenCalledWith('perfil');
  });

  it("tells anyone else whose it is, without a button that isn't theirs", () => {
    const { container } = show({ tracker: 'Linear', reason: 'unknown', responsible: { login: 'luis', name: 'Luis' } });

    expect(container.textContent).toContain('Luis no ha indicado quién es en Linear.');
    expect(container.querySelector('button')).toBeNull();
  });

  it('says who the tracker refused', () => {
    const { container } = show({ tracker: 'JIRA', reason: 'rejected', who: 'Ana R.', responsible: { login: 'ana', name: 'Ana' } });

    expect(container.textContent).toContain('JIRA no aceptó a Ana R.');
  });

  it('is nothing on an issue with its assignee', () => {
    const { container } = show(undefined);

    expect(container.querySelector('.blockbar')).toBeNull();
  });
});
