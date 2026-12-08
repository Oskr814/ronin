import { describe, expect, it } from 'vitest';
import { liveArgs } from '@platform/agents/live-claude.js';
import type { PrFile } from '@platform/github/github.js';
import { changeReply, changeText, opening, presentText, questionText, readProposed } from '../prompts.js';
import type { StoredChange } from '../changes-store.js';
import type { StoredQuestion } from '../store.js';

const Q: StoredQuestion = {
  id: '1',
  repo: 'northwind/shoppingcart',
  pr: 12,
  headSha: 'aaa1111222',
  path: 'src/a.ts',
  from: 3,
  to: 5,
  quote: 'const x = 40;',
  question: '¿Por qué 40?',
  answer: null,
  status: 'answering',
  error: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-07T00:00:00Z',
  parentId: null,
  proposedChange: null,
};
const FILE = { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -3 +3 @@\n-const x = 30;\n+const x = 40;' } as never;

describe("the companion's messages", () => {
  it('asks with the lines, what was selected and the file diff', () => {
    const text = questionText(Q, FILE, 'aaa1111222');

    expect(text).toContain('`src/a.ts`, líneas 3–5 (commit aaa1111)');
    expect(text).toContain('const x = 40;');
    expect(text).toContain('+const x = 40;');
    expect(text).toContain('¿Por qué 40?');
    expect(text).not.toContain('Ojo');
  });

  it('goes on in a thread with what was asked and answered before in it', () => {
    // Arrange
    const first = { ...Q, status: 'answered' as const, answer: 'Es el límite del carrito.' };
    const next = { ...Q, id: '2', parentId: '1', question: '¿Y si pasa de 40?' };

    // Act
    const text = questionText(next, FILE, 'aaa1111222', [first]);

    // Assert
    expect(text).toContain('ana-dev sigue la conversación sobre `src/a.ts`, líneas 3–5');
    expect(text).toContain('**ana-dev:** ¿Por qué 40?\n\n**Tú:** Es el límite del carrito.');
    expect(text).toContain('Lo que pregunta ahora: ¿Y si pasa de 40?');
    expect(text).toContain('const x = 40;');
  });

  it('takes the change ronin offers out of its answer, and leaves an answer without one as it is', () => {
    // Act
    const offered = readProposed('Cambiaría el 40 por 50 en `src/a.ts`.\n\nCAMBIO: Poner 50 en vez de 40');
    const plain = readProposed('Es el tope del carrito.');

    // Assert
    expect(offered).toEqual({ answer: 'Cambiaría el 40 por 50 en `src/a.ts`.', proposed: 'Poner 50 en vez de 40' });
    expect(plain).toEqual({ answer: 'Es el tope del carrito.', proposed: null });
  });

  it('warns when the clone is on another commit', () => {
    expect(questionText(Q, FILE, 'bbb2222333')).toContain('el clon está en bbb2222');
  });

  it('reads the diff first on a PR without a session, and not when it goes on from one', () => {
    const base = { repo: Q.repo, pr: 12, branch: 'feat/x', files: [FILE] };

    expect(opening({ ...base, resumed: false })).toContain('+const x = 40;');
    expect(opening({ ...base, resumed: true })).not.toContain('+const x = 40;');
  });

  it('runs on a copy of the session it goes on from', () => {
    const args = liveArgs({ pluginDir: '/p', tools: ['Read'], resume: 'ses-1', fork: true });

    expect(args.join(' ')).toContain('--resume ses-1 --fork-session');
    expect(liveArgs({ pluginDir: '/p', resume: 'ses-1' })).not.toContain('--fork-session');
  });
});

describe('asking the companion to present its PR', () => {
  it('says whose PR it is and brings the diff, warning when the clone is elsewhere', () => {
    const text = presentText({
      headSha: 'abc1234def',
      cloneAt: '9999999aaa',
      files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 } as PrFile],
      diff: '### a.ts\n    1     1  │x',
      resumed: false,
    });

    expect(text).toMatch(/ronin:present-pr/);
    expect(text).toMatch(/Lo escribió otra persona/);
    expect(text).toContain('a.ts (modified, +1 −0)');
    expect(text).toContain('### a.ts');
    expect(text).toMatch(/el clon está en 9999999/);
  });

  it('goes on from the session that wrote it, without repeating the diff in the opening', () => {
    const text = presentText({ headSha: 'abc1234', cloneAt: 'abc1234', files: [], diff: '', resumed: true });
    const open = opening({ repo: 'northwind/shoppingcart', pr: 7, branch: 'ronin/7', resumed: false, files: [] });

    expect(text).toMatch(/Lo escribiste tú/);
    expect(text).not.toMatch(/el clon está/);
    expect(open).toMatch(/con el diff que viene abajo/);
  });
});

// #898, part 6: a change asked of the companion, which edits the clone this time.
const C: StoredChange = {
  id: '7',
  repo: 'northwind/shoppingcart',
  pr: 12,
  headSha: 'aaa1111222',
  path: 'src/a.ts',
  from: 3,
  to: 3,
  quote: 'const x = 40;',
  request: 'Que sea 50',
  status: 'working',
  reply: null,
  subject: null,
  commitSha: null,
  files: [],
  error: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-08T00:00:00.000Z',
  page: null,
  pick: null,
  questionId: null,
};

describe('a change asked of the companion', () => {
  it('asks it to edit, says what was undone, and wants the commit subject last', () => {
    // Act
    const text = changeText(C, { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+const x = 40;' } as PrFile, [
      'El botón en naranja',
    ]);

    // Assert
    expect(text).toMatch(/Cambio que pide ana-dev sobre `src\/a.ts`, línea 3/);
    expect(text).toMatch(/deshizo[\s\S]*- El botón en naranja/);
    expect(text).toMatch(/Esta vez sí cambias archivos/);
    expect(text).toMatch(/`Commit: <asunto del commit>`/);
    expect(text).toMatch(/Si es una pregunta, contéstala sin cambiar nada, directo/);
    expect(text).toMatch(/`ronin-act app.exec`[^.]*tienes Bash, y es el único comando que corres/);
  });

  it('reads the subject off the reply, or takes its first line', () => {
    // Act
    const given = changeReply('Cambié 40 por 50 en `src/a.ts`.\n\nCommit: Sube el límite a 50');
    const none = changeReply('## Nada que cambiar\nYa es 50.');

    // Assert
    expect(given).toEqual({ text: 'Cambié 40 por 50 en `src/a.ts`.', subject: 'Sube el límite a 50' });
    expect(none.subject).toBe('Nada que cambiar');
    expect(changeReply('Commit: feat(tareas): /tasks/done envía la cantidad de completadas en la cabecera X-Total').subject).toBe(
      'feat(tareas): /tasks/done envía la cantidad de completadas en la…',
    );
  });
});
