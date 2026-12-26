import { describe, expect, it } from 'vitest';
import { ActionRefused, describeActions, validateAction, type RunScope } from '../catalog.js';
import { executeAction, rootCheckout } from '../executors.js';
import { CHAT_ACTION_NAMES, CHAT_ACTION_OF, chatActionsFor } from './chat.js';

// What ronin may ask for from the chat (#1081): only a chat session sees it,
// and the agent names nothing but what each one takes.

const chat: RunScope = { threads: [], triggers: [], allowed: [...CHAT_ACTION_NAMES], chat: true };

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'aceptada',
    (e) => (e instanceof ActionRefused ? e.message : `otro error: ${e}`),
  );

describe("the chat's actions", () => {
  it('take only what each one needs: a repo, a number, a person or a commit is refused', async () => {
    // Arrange
    const extra = [
      ['pr.approve', { repo: 'northwind/shoppingcart' }],
      ['pr.merge', { headSha: 'abc1234' }],
      ['pr.close', { reason: 'Otro enfoque', number: 27 }],
      ['work.delegate', { text: 'Con envío', login: 'persona' }],
    ] as const;

    // Act
    const refused = await Promise.all(extra.map(([name, input]) => refusal(validateAction(chat, name, input))));

    // Assert
    expect(refused.every((r) => r !== 'aceptada')).toBe(true);
  });

  it('check their text: asking for changes needs one, and a reason mentions nobody', async () => {
    // Act
    const empty = await refusal(validateAction(chat, 'pr.request-changes', {}));
    const mention = await refusal(validateAction(chat, 'pr.close', { reason: 'Lo pidió @persona' }));
    const long = await refusal(validateAction(chat, 'pr.close', { reason: 'a'.repeat(4_001) }));
    const ok = await validateAction(chat, 'pr.request-changes', { body: '  Falta el caso de un cliente sin pedidos.  ' });

    // Assert
    expect(empty).toContain('body');
    expect(mention).toContain('@');
    expect(long).toContain('reason');
    expect(ok).toEqual({ name: 'pr.request-changes', input: { body: 'Falta el caso de un cliente sin pedidos.' } });
  });

  it('mention whom the person said to where it is published, and change a title, a description or both (#1198)', async () => {
    // Act
    const comment = await validateAction(chat, 'comment.post', { on: 'pr', body: '@ana-qa, ¿lo revisas?' });
    const changes = await validateAction(chat, 'pr.request-changes', { body: 'Falta lo que dijo @ana-qa' });
    const edited = await validateAction(chat, 'pr.edit', { body: 'Con @ana-qa' });
    const nothing = await refusal(validateAction(chat, 'issue.edit', {}));
    const lines = await refusal(validateAction(chat, 'issue.edit', { title: 'Uno\nDos' }));

    // Assert
    expect(comment.input).toEqual({ on: 'pr', body: '@ana-qa, ¿lo revisas?' });
    expect(changes.input).toEqual({ body: 'Falta lo que dijo @ana-qa' });
    expect(edited.input).toEqual({ body: 'Con @ana-qa' });
    expect(nothing).toContain('falta qué cambiar');
    expect(lines).toContain('una sola línea');
  });

  it('analyze a PR with what to look at, in the person’s words and nothing else (#1149)', async () => {
    // Act
    const plain = await validateAction(chat, 'pr.analyze', {});
    const focused = await validateAction(chat, 'pr.analyze', { focus: '  las validaciones de fechas ' });
    const long = await refusal(validateAction(chat, 'pr.analyze', { focus: 'a'.repeat(301) }));
    const number = await refusal(validateAction(chat, 'pr.analyze', { number: 27 }));

    // Assert
    expect(plain).toEqual({ name: 'pr.analyze', input: {} });
    expect(focused.input).toEqual({ focus: 'las validaciones de fechas' });
    expect(long).toContain('focus');
    expect(number).not.toBe('aceptada');
    expect(CHAT_ACTION_OF['pr.analyze']).toEqual({ action: 'analyze', card: false });
  });

  it('mark which held answer is about the change, only with true (#1121)', async () => {
    // Arrange
    const replies = (change: unknown) => ({ replies: [{ comment: 'review-comment:7', text: 'Listo.', change }], after: 'send' });

    // Act
    const marked = await validateAction(chat, 'comment.reply', replies(true));
    const refused = await refusal(validateAction(chat, 'comment.reply', replies(false)));

    // Assert
    expect(marked.input).toEqual(replies(true));
    expect(refused).toContain('change');
  });

  it("aren't seen nor asked by a run, even listed in its scope", async () => {
    // Arrange
    const run: RunScope = { ...chat, chat: undefined, allowed: ['pr.comment', 'pr.approve'] };

    // Act
    const listed = describeActions(run).map((a) => a.name);
    const asked = await refusal(validateAction(run, 'pr.approve', {}));
    const ran = await refusal(executeAction(run, rootCheckout('/tmp/x', 'northwind/shoppingcart'), { name: 'pr.approve', input: {} }));

    // Assert
    expect(listed).toEqual(['pr.comment']);
    expect(asked).toContain('no puede usar');
    expect(ran).toContain('no puede usar');
  });

  it('are offered for what the page offers, and the reads always', () => {
    // Act
    const offered = chatActionsFor(['approve', 'close-pr', 'rerun-checks']);

    // Assert
    expect(offered).toEqual([
      'pr.approve',
      'pr.close',
      'preview.logs',
      'checks.rerun',
      'page.actions',
      'read.item',
      'read.diff',
      'read.checks',
      'read.findings',
      'read.file',
      'read.issues',
      'read.runs',
      'read.meeting',
      'read.requests',
      'read.models',
      'read.repos',
      'read.files',
    ]);
    expect(Object.keys(CHAT_ACTION_OF)).toEqual(CHAT_ACTION_NAMES);
  });

  it('offer reading the preview only where Levantar la preview is offered', () => {
    // Act
    const without = chatActionsFor(['approve']);
    const offered = chatActionsFor(['preview']);

    // Assert
    expect(without).not.toContain('read.preview');
    expect(offered).toEqual(expect.arrayContaining(['preview.up', 'read.preview']));
  });

  it('delegate an issue named by its key or owner/repo#N, or the page’s without one', async () => {
    // Act
    const own = await validateAction(chat, 'work.delegate', { text: 'Con envío' });
    const key = await validateAction(chat, 'work.delegate', { item: ' SAN-39 ', text: 'Con envío' });
    const other = await validateAction(chat, 'work.delegate', { item: 'contoso/contoso#4' });
    const refused = await Promise.all(
      [{ item: '27' }, { item: 'SAN 39' }, { item: 'SAN-39', from: 'workspace' }].map((input) => refusal(validateAction(chat, 'work.delegate', input))),
    );

    // Assert
    expect([own.input, key.input, other.input]).toEqual([{ text: 'Con envío' }, { item: 'SAN-39', text: 'Con envío' }, { item: 'contoso/contoso#4' }]);
    expect(refused.every((r) => r !== 'aceptada')).toBe(true);
  });

  it('delegate with an agent and one of its level or model, never both or none (#1137)', async () => {
    // Act
    const level = await validateAction(chat, 'work.delegate', { run: { agent: '3', level: 'advanced' } });
    const model = await validateAction(chat, 'work.delegate', { run: { agent: '3', model: 'opus' } });
    const refused = await Promise.all(
      [
        { model: 'opus' },
        { run: { level: 'advanced' } },
        { run: { agent: '3' } },
        { run: { agent: '3', level: 'advanced', model: 'opus' } },
        { run: { agent: '3', level: 'maximo' } },
      ].map((input) => refusal(validateAction(chat, 'work.delegate', input))),
    );

    // Assert
    expect([level.input, model.input]).toEqual([{ run: { agent: '3', level: 'advanced' } }, { run: { agent: '3', model: 'opus' } }]);
    expect(refused.every((r) => r !== 'aceptada')).toBe(true);
  });

  it('read an item or a file by what names it, never by a path out of the repository (#959)', async () => {
    // Act
    const item = await validateAction(chat, 'read.item', { item: ' #27 ' });
    const key = await validateAction(chat, 'read.item', { item: 'SAN-39' });
    const other = await validateAction(chat, 'read.diff', { item: 'contoso/contoso#4', path: 'src/a.ts' });
    const file = await validateAction(chat, 'read.file', { repo: 'contoso/contoso', path: 'README.md', ref: 'main' });
    const refused = await Promise.all(
      [
        ['read.item', { item: '27' }],
        ['read.item', { item: '#27', login: 'persona' }],
        ['read.item', { item: 'SAN 39' }],
        ['read.diff', { item: 'SAN-39' }],
        ['read.file', { repo: 'contoso', path: 'README.md' }],
        ['read.file', { repo: 'contoso/contoso', path: '../secreto' }],
        ['read.file', { repo: 'contoso/contoso', path: '/etc/passwd' }],
        ['read.file', { repo: 'contoso/contoso', path: 'a', ref: 'main; rm' }],
        ['read.files', { repo: 'contoso/contoso', path: '../secreto' }],
        ['read.files', { repo: 'contoso/contoso', search: 'a\nb' }],
      ].map(([name, input]) => refusal(validateAction(chat, name as 'read.item', input))),
    );

    // Assert
    expect([item.input, key.input, other.input, file.input]).toEqual([
      { item: '#27' },
      { item: 'SAN-39' },
      { item: 'contoso/contoso#4', path: 'src/a.ts' },
      { repo: 'contoso/contoso', path: 'README.md', ref: 'main' },
    ]);
    expect(refused.every((r) => r !== 'aceptada')).toBe(true);
  });
});
