import { describe, it, expect } from 'vitest';
import {
  classifyMetaCommand,
  suggestCommand,
  levenshtein,
  renderMetaReply,
  renderCommandTable,
  withHelpFooter,
  renderMovedReply,
  HELP_FOOTER_MARKER,
} from '../help.js';

describe('classifyMetaCommand', () => {
  it('recognizes /help in both contexts', () => {
    expect(classifyMetaCommand('@ronin /help', 'ronin', 'pr')).toEqual({ kind: 'help' });
    expect(classifyMetaCommand('@ronin /help', 'ronin', 'issue')).toEqual({ kind: 'help' });
  });

  it('is case-insensitive for both the handle and the command', () => {
    expect(classifyMetaCommand('@Ronin /HELP', 'ronin', 'pr')).toEqual({ kind: 'help' });
  });

  it('lets a command through where it applies', () => {
    expect(classifyMetaCommand('@ronin /fix-comments', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /spike backoffice revisá el checkout', 'ronin', 'issue')).toBeNull();
  });

  it('lets /preview through on a PR, with or without an app', () => {
    expect(classifyMetaCommand('@ronin /preview', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /preview backoffice', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /preview', 'ronin', 'issue')).toEqual({ kind: 'wrong-context', command: 'preview' });
  });

  it('lets /resolve-conflicts and its aliases through on a PR only', () => {
    expect(classifyMetaCommand('@ronin /resolve-conflicts', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /fix-conflicts', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /resolve-conflicts', 'ronin', 'issue')).toEqual({ kind: 'wrong-context', command: 'resolve-conflicts' });
    expect(classifyMetaCommand('@ronin /resolve-conflcts', 'ronin', 'pr')).toEqual({
      kind: 'unknown',
      token: 'resolve-conflcts',
      suggestion: 'resolve-conflicts',
    });
  });

  it('accepts a command alias as the command itself', () => {
    expect(classifyMetaCommand('@ronin /preview-stop', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin /preview-stop', 'ronin', 'issue')).toEqual({ kind: 'wrong-context', command: 'preview' });
    expect(renderMetaReply({ kind: 'help' }, 'ronin', 'pr')).not.toContain('preview-stop');
  });

  it('flags a command used in the wrong place', () => {
    expect(classifyMetaCommand('@ronin /spike backoffice', 'ronin', 'pr')).toEqual({ kind: 'wrong-context', command: 'spike' });
    expect(classifyMetaCommand('@ronin /fix-comments', 'ronin', 'issue')).toEqual({ kind: 'wrong-context', command: 'fix-comments' });
  });

  it('knows /prototype on an issue, with its app, and nowhere else', () => {
    const onIssue = classifyMetaCommand('@ronin /prototype backoffice el modal', 'ronin', 'issue');
    const withoutApp = classifyMetaCommand('@ronin /prototype', 'ronin', 'issue');
    const onPr = classifyMetaCommand('@ronin /prototype backoffice', 'ronin', 'pr');

    expect(onIssue).toBeNull();
    expect(withoutApp).toMatchObject({ kind: 'bad-usage', command: 'prototype' });
    expect(onPr).toMatchObject({ kind: 'wrong-context', command: 'prototype' });
    expect(renderCommandTable('ronin', 'issue')).toContain('`@ronin /prototype <aplicación> [qué mostrar]`');
  });

  it('lists the plain-words request on a PR only', () => {
    expect(renderCommandTable('ronin', 'pr')).toContain('`@ronin <pedido>`');
    expect(renderCommandTable('ronin', 'issue')).not.toContain('<pedido>');
  });

  it('flags /spike with no app_name instead of letting it through silently', () => {
    expect(classifyMetaCommand('@ronin /spike', 'ronin', 'issue')).toEqual({ kind: 'bad-usage', command: 'spike' });
    expect(classifyMetaCommand('@ronin /spike   ', 'ronin', 'issue')).toEqual({ kind: 'bad-usage', command: 'spike' });
  });

  it('lets /spike through once it has an app_name, with or without an instruction', () => {
    expect(classifyMetaCommand('@ronin /spike backoffice', 'ronin', 'issue')).toBeNull();
    expect(classifyMetaCommand('@ronin /spike backoffice revisá el checkout', 'ronin', 'issue')).toBeNull();
  });

  it('flags an unknown command, with a suggestion when one is close', () => {
    expect(classifyMetaCommand('@ronin /fix-coments', 'ronin', 'pr')).toEqual({ kind: 'unknown', token: 'fix-coments', suggestion: 'fix-comments' });
    expect(classifyMetaCommand('@ronin /deploy', 'ronin', 'pr')).toEqual({ kind: 'unknown', token: 'deploy' });
  });

  it('only looks at the token right after the mention', () => {
    expect(classifyMetaCommand('@ronin revisá /src/foo.ts', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('@ronin por favor', 'ronin', 'pr')).toBeNull();
    expect(classifyMetaCommand('sin mención /help', 'ronin', 'pr')).toBeNull();
  });
});

describe('suggestCommand', () => {
  it('matches a typo within edit distance 2', () => {
    expect(suggestCommand('fixcomments', 'pr')).toBe('fix-comments');
    expect(suggestCommand('spkie', 'issue')).toBe('spike');
    expect(suggestCommand('hlep', 'pr')).toBe('help');
  });

  it('matches a prefix of at least 3 characters', () => {
    expect(suggestCommand('fix', 'pr')).toBe('fix-comments');
    expect(suggestCommand('fi', 'pr')).toBeUndefined();
  });

  it('never suggests a command that does not apply in this context', () => {
    expect(suggestCommand('spik', 'pr')).toBeUndefined();
    expect(suggestCommand('fix-coments', 'issue')).toBeUndefined();
  });
});

describe('levenshtein', () => {
  it('computes edit distance', () => {
    expect(levenshtein('fix-coments', 'fix-comments')).toBe(1);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(levenshtein('same', 'same')).toBe(0);
  });
});

describe('renderMetaReply', () => {
  it('lists only the commands that apply in the current context', () => {
    const onPr = renderMetaReply({ kind: 'help' }, 'ronin', 'pr');
    expect(onPr).toContain('`@ronin /fix-comments`');
    expect(onPr).toContain('`@ronin <pedido>`');
    expect(onPr).not.toContain('/spike');

    const onIssue = renderMetaReply({ kind: 'help' }, 'ronin', 'issue');
    expect(onIssue).toContain('`@ronin /spike <aplicación> [instrucción]`');
    expect(onIssue).not.toContain('/fix-comments');
  });

  // #678: one line, and the table only for /help.
  it('answers a typo in one line, with the suggestion and where the list is', () => {
    const reply = renderMetaReply({ kind: 'unknown', token: 'fix-coments', suggestion: 'fix-comments' }, 'ronin', 'pr');
    expect(reply).toBe('No conozco `/fix-coments`. ¿Quisiste decir `/fix-comments`? `@ronin /help` lista los comandos.');
  });

  it('lists the commands, with the docs, only for /help', () => {
    const reply = renderMetaReply({ kind: 'help' }, 'ronin', 'pr');
    expect(reply).toContain('| Comando | Qué hace |');
    expect(reply).toContain('https://oskr814.github.io/ronin/referencia/comandos/');
  });

  it('shows the exact usage for a command missing a required argument', () => {
    const reply = renderMetaReply({ kind: 'bad-usage', command: 'spike' }, 'ronin', 'issue');
    expect(reply).toContain('Uso: `@ronin /spike <aplicación> [instrucción]`.');
  });
});

describe('withHelpFooter', () => {
  it('appends the footer once and is idempotent', () => {
    const once = withHelpFooter('Descripción del slice', 'ronin');
    expect(once).toMatch(/^Descripción del slice\n\n<!-- ronin:help -->/);
    expect(once).toContain(renderCommandTable('ronin', 'pr'));
    expect(withHelpFooter(once, 'ronin')).toBe(once);
  });

  it('works on an empty body', () => {
    expect(withHelpFooter('', 'ronin').startsWith(HELP_FOOTER_MARKER)).toBe(true);
  });

  it('links the PR on the tablero, where what is asked from there is answered (#446)', () => {
    const body = withHelpFooter('Descripción', 'ronin', 'https://tablero.example/acme/web/pull/42');
    expect(body).toContain(`${HELP_FOOTER_MARKER}\n🥷 [Abrir en el tablero de ronin](https://tablero.example/acme/web/pull/42)`);
    expect(withHelpFooter('Descripción', 'ronin')).not.toContain('tablero de ronin');
  });

  it('has no table of commands when orders in comments are not read (§8 step 4)', () => {
    const body = withHelpFooter('Descripción', 'ronin', 'https://tablero.example/acme/web/pull/42', false);

    expect(body).toBe(
      `Descripción\n\n${HELP_FOOTER_MARKER}\n🥷 [Abrir en el tablero de ronin](https://tablero.example/acme/web/pull/42): lo que necesites de ronin en este pull request se pide desde ahí, y ahí están sus respuestas.`,
    );
  });
});

describe('renderMovedReply', () => {
  it('says where to ask on a PR, and that the reviews are still attended', () => {
    const reply = renderMovedReply('pr', 'https://tablero.example/acme/web/pull/42');

    expect(reply).toBe(
      'Ya no leo pedidos en los comentarios: lo que necesites de mí, pídelo desde el tablero de ronin, en [la ficha de este pull request](https://tablero.example/acme/web/pull/42).\n\nEn mis pull requests, las reviews que piden cambios las sigo atendiendo.',
    );
  });

  it('names the issue without a link when the tablero has no address', () => {
    const reply = renderMovedReply('issue');

    expect(reply).toBe('Ya no leo pedidos en los comentarios: lo que necesites de mí, pídelo desde el tablero de ronin, en la ficha de este issue.');
  });
});
