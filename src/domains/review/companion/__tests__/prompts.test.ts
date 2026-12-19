import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { changeReply, changeText, followUpText, hookText, opening, presentText } from '../prompts.js';
import type { StoredChange } from '../changes-store.js';

const FILE = { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -3 +3 @@\n-const x = 30;\n+const x = 40;' } as never;

describe("the companion's messages", () => {
  it('reads the diff first on a PR without a session, and not when it goes on from one', () => {
    const base = { repo: 'northwind/shoppingcart', pr: 12, branch: 'feat/x', files: [FILE] };

    expect(opening({ ...base, resumed: false })).toContain('+const x = 40;');
    expect(opening({ ...base, resumed: true })).not.toContain('+const x = 40;');
  });
});

describe('asking the companion to present its PR', () => {
  it('says whose PR it is and brings the diff, warning when the clone is elsewhere', () => {
    const text = presentText({
      headSha: 'abc1234def',
      cloneAt: '9999999aaa',
      files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 } as ChangedFile],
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

  it('asks to look first at what the person asked for in the chat, and to mark the findings about it (#1149)', () => {
    // Arrange
    const base = { headSha: 'abc1234', cloneAt: 'abc1234', files: [], diff: '', resumed: false };

    // Act
    const asked = presentText({ ...base, focus: 'las validaciones\n de los cupones' });
    const plain = presentText(base);

    // Assert
    expect(asked).toContain('La persona pidió fijarse sobre todo en: las validaciones de los cupones.');
    expect(asked).toContain('"focus": true');
    expect(plain).not.toMatch(/fijarse sobre todo/);
    expect(plain).not.toContain('\n\n\n');
  });
});

describe('asking the companion to analyze only the new commits (#1149, part 4)', () => {
  it('brings the findings already there, with their ids, and only the diff of the new commits', () => {
    // Arrange
    const known = [
      {
        id: 'f1',
        kind: 'bug',
        status: 'open',
        path: 'src/cart.ts',
        lineFrom: 3,
        lineText: '  if (cupon) aplicar();',
        title: 'El cupón',
        text: 'No se valida.',
      },
      {
        id: 'f2',
        kind: 'risk',
        status: 'resolved',
        path: 'src/cart.ts',
        lineFrom: 9,
        lineText: 'return total;',
        title: 'El total',
        text: 'Puede ser negativo.',
      },
    ];

    // Act
    const text = followUpText({
      headSha: 'bbb2222999',
      since: 'aaa1111999',
      commits: 2,
      cloneAt: 'bbb2222999',
      diff: '+3 if (cupon && valido)',
      known,
      resumed: false,
    });

    // Assert
    expect(text).toContain('desde el último análisis (aaa1111) llegaron 2 commits, hasta bbb2222');
    expect(text).toContain('- id `f1` · bug · abierto · src/cart.ts:3 `if (cupon) aplicar();`\n  El cupón: No se valida.');
    expect(text).toContain('resuelto por una persona');
    expect(text).toContain('+3 if (cupon && valido)');
    expect(text).not.toMatch(/Ojo: el clon/);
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
    const text = changeText(C, { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+const x = 40;' } as ChangedFile, [
      'El botón en naranja',
    ]);

    // Assert
    expect(text).toMatch(/Cambio que pide ana-dev sobre `src\/a.ts`, línea 3/);
    expect(text).toMatch(/deshizo[\s\S]*- El botón en naranja/);
    expect(text).toMatch(/Esta vez sí cambias archivos/);
    expect(text).toMatch(/`Commit: <asunto del commit>`/);
    expect(text).toMatch(/Si es una pregunta, contéstala sin cambiar nada, directo/);
    expect(text).toMatch(/ajústalo en su base con `ronin-act app.exec`/);
    expect(text).toMatch(/Para borrar un archivo, corre `git rm <ruta>`/);
    expect(text).toMatch(/agrega o actualiza sus pruebas[\s\S]*córrelas antes de terminar/);
  });

  it('gives back what the hooks printed when they refuse the commit, for the agent to fix', () => {
    // Act
    const text = hookText('174:8  error  Unsafe assignment of an `any` value');

    // Assert
    expect(text).toMatch(/los hooks del repositorio lo rechazaron/);
    expect(text).toContain('```\n174:8  error  Unsafe assignment of an `any` value\n```');
    expect(text).toMatch(/No hagas el commit/);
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
