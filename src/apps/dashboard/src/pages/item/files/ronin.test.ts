import { describe, expect, it } from 'vitest';
import type { PrChange, PrQuestion } from '@domains/review/companion/types.js';
import { askedLines, roninByFile, roninEntries, roninGroups } from './ronin.js';

// What was asked of ronin in a PR's Archivos (#960), with invented questions and changes.
const at = '2026-10-21T14:00:00Z';
const question = (over: Partial<PrQuestion> = {}): PrQuestion => ({
  id: '1',
  headSha: 'def5678',
  path: 'src/app.js',
  from: 60,
  to: 62,
  quote: '',
  question: '¿Por qué filtrar en memoria?',
  answer: 'El store no filtra.',
  status: 'answered',
  error: null,
  askedBy: 'carla-dev',
  askedAt: at,
  parentId: null,
  proposedChange: null,
  resolvedBy: null,
  ...over,
});
const change = (over: Partial<PrChange> = {}): PrChange => ({
  id: '9',
  headSha: 'def5678',
  path: 'src/app.js',
  from: 64,
  to: 64,
  quote: '',
  request: 'Que lleve el total',
  status: 'done',
  reply: null,
  subject: 'Con el total',
  commitSha: 'b5c6d7e'.padEnd(40, '0'),
  files: ['src/app.js'],
  error: null,
  askedBy: 'carla-dev',
  askedAt: at,
  page: null,
  pick: null,
  questionId: null,
  ...over,
});

describe('what was asked of ronin', () => {
  it('is each question that opened a thread and each change asked on its own, with its state', () => {
    // Arrange
    const questions = [question(), question({ id: '2', parentId: '1', question: 'Hazlo en el store', status: 'pending' })];
    const changes = [change(), change({ id: '10', path: null, from: null, to: null, request: 'El botón en azul', status: 'working', commitSha: null })];

    // Act
    const entries = roninEntries(questions, changes);

    // Assert
    expect(entries.map((e) => [e.kind, e.path, e.text, e.tone, e.state, e.sha, e.thread])).toEqual([
      ['pregunta', 'src/app.js', '¿Por qué filtrar en memoria?', 'run', 'en curso', null, '[data-question="1"]'],
      ['pedido', 'src/app.js', 'Que lleve el total', 'warn', 'sin enviar', 'b5c6d7e', '[data-change="9"]'],
      ['pedido', null, 'El botón en azul', 'run', 'en curso', null, '[data-change="10"]'],
    ]);
  });

  it("takes a change made from a question's thread as that question's, with the change's state", () => {
    // Arrange
    const questions = [question()];
    const changes = [change({ questionId: '1', status: 'failed', commitSha: null })];

    // Act
    const entries = roninEntries(questions, changes);

    // Assert
    expect(entries.map((e) => [e.kind, e.state])).toEqual([['pregunta', 'no se pudo']]);
  });

  it('counts them by file, groups them in the order of the files, those from the preview last, and marks their lines', () => {
    // Arrange
    const entries = roninEntries(
      [question({ path: 'test/app.test.js', from: 119, to: 120 })],
      [change(), change({ id: '10', path: null, from: null, to: null })],
    );

    // Act
    const byFile = roninByFile(entries);
    const groups = roninGroups(entries, ['src/app.js', 'test/app.test.js']).map(([path, list]) => [path, list.length]);

    // Assert
    expect([...byFile]).toEqual([
      ['test/app.test.js', 1],
      ['src/app.js', 1],
    ]);
    expect(groups).toEqual([
      ['src/app.js', 1],
      ['test/app.test.js', 1],
      [null, 1],
    ]);
    expect([...askedLines(entries, 'test/app.test.js')]).toEqual([119, 120]);
  });
});
