// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { commandName, latestOfEach } from './Commands.js';

const cmd = (id: string, kind: string, number: number | null = 42, text?: string): ItemCommand => ({
  id,
  repo: 'acme/tienda',
  number,
  workId: null,
  kind,
  args: text ? { text } : {},
  requestedBy: 'ana-dev',
  status: 'done',
  messages: [],
  runId: null,
  runIds: [],
  stages: [],
  error: null,
  createdAt: '',
  startedAt: null,
  finishedAt: null,
});

describe('latestOfEach', () => {
  it("keeps, newest first, one row for each thing asked of a PR: a preview's latest, whatever the app or step", () => {
    const list = [cmd('5', 'preview'), cmd('4', 'preview-stop'), cmd('3', 'preview'), cmd('2', 'adjust'), cmd('1', 'adjust'), cmd('0', 'preview', 43)];
    expect(latestOfEach(list).map((c) => c.id)).toEqual(['5', '2', '0']);
  });

  it('counts turning the auto-merge on and off as the same thing', () => {
    expect(latestOfEach([cmd('2', 'auto-merge-off'), cmd('1', 'auto-merge-on')]).map((c) => c.id)).toEqual(['2']);
  });
});

describe('what came with words (#703)', () => {
  it('is never folded into another of its kind: each adjustment and answer stays', () => {
    const asked = [
      cmd('4', 'adjust', 42, 'Que diga «Guardar»'),
      cmd('3', 'preview'),
      cmd('2', 'answer', 42, 'Sí, en pesos'),
      cmd('1', 'adjust', 42, 'Sin el borde rojo'),
    ];

    const kept = latestOfEach(asked);

    expect(kept.map((c) => c.id)).toEqual(['4', '3', '2', '1']);
  });
});

describe('commandName', () => {
  it("says what it was asked on: the number, or the key of another tracker's work, which has none", () => {
    const onIssue = commandName(cmd('1', 'spec'), 'acme/tienda#42');
    const onWork = commandName(cmd('2', 'spec', null), 'tienda/TIE-31');
    const unknown = commandName(cmd('3', 'unblock', null));

    expect(onIssue).toBe('Spec para #42');
    expect(onWork).toBe('Spec para TIE-31');
    expect(unknown).toBe('Respuesta para destrabar el issue');
  });
});
