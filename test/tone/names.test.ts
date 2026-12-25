import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namesIn, namesInFile } from './names.js';

// What ronin writes in a repository or a tracker doesn't name it (#1347):
// the files that make those texts. One that starts writing there is added.

const ROOT = resolve(import.meta.dirname, '..', '..');

const WRITERS = [
  'src/apps/api/dashboard/items/new-issue.ts',
  'src/apps/api/tick/steps/approved-specs.ts',
  'src/domains/develop/auto-merge.ts',
  'src/domains/develop/autonomy/changes.ts',
  'src/domains/develop/autonomy/improve.ts',
  'src/domains/develop/conflicts.ts',
  'src/domains/explorations/develop.ts',
  'src/domains/explorations/feedback.ts',
  'src/domains/explorations/pr.ts',
  'src/domains/explorations/tracker.ts',
  'src/domains/meetings/approve.ts',
  'src/domains/model/work-context.ts',
  'src/domains/portal/cancel.ts',
  'src/domains/portal/issue.ts',
  'src/domains/portal/team-close.ts',
  'src/domains/portal/team-conversation.ts',
  'src/domains/portal/tracker.ts',
  'src/domains/previews/preview/replies.ts',
  'src/domains/review/companion/actions.ts',
  'src/domains/spec/issue-prototype.ts',
  'src/domains/spec/migrate.ts',
  'src/domains/spec/milestones.ts',
  'src/domains/spec/spec-flow.ts',
  'src/platform/integrations/contract/spec-text.ts',
  'src/platform/integrations/linear/spec.ts',
];

// The dashboard doesn't name ronin (#1357): it says what happens, or names the
// thing. The texts from before the rule are counted by file in
// names-baseline.json: none may gain one, and each leaves the list at zero.
const BASELINE = JSON.parse(readFileSync(join(import.meta.dirname, 'names-baseline.json'), 'utf8')) as Record<string, number>;

function dashboardNames(): Record<string, string[]> {
  const listed = execFileSync('git', ['ls-files', '--', 'src/apps/dashboard/src', 'src/apps/live/src', 'src/ui', 'src/apps/api/dashboard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const files = listed.split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));

  return Object.fromEntries(files.map((f) => [f, namesInFile(resolve(ROOT, f))] as const).filter(([, names]) => names.length > 0));
}

// ronin as the subject of a continuous or a waiting state: none is left, and
// none comes back in a file the baseline still lists. Ajustes is apart.
const UNDER_WAY = /(?<![\w/.:@-])ronin (lo |la |los |las |te )?(está|trabaja|trabajando|responde|respondiendo)\b|(en cola|esperando|espera) (para|a) ronin\b/i;

describe('what the dashboard says', () => {
  const names = dashboardNames();

  it('does not name ronin, or no more than before the rule', () => {
    const grew = Object.entries(names)
      .filter(([file, found]) => found.length > (BASELINE[file] ?? 0))
      .map(([file, found]) => `${file} (${found.length}, eran ${BASELINE[file] ?? 0}):\n  ${found.join('\n  ')}`);

    expect(grew, 'El tablero no nombra a ronin: va en tercera persona o en impersonal (AGENTS.md, «El tono»).').toEqual([]);
  });

  it('leaves the baseline once a file names it no more', () => {
    const clean = Object.keys(BASELINE).filter((file) => !(file in names));

    expect(clean, 'Ya no nombran a ronin: sácalos de test/tone/names-baseline.json.').toEqual([]);
  });

  it('does not name it in what is under way', () => {
    const named = Object.entries(names)
      .filter(([file]) => !file.includes('/pages/settings/'))
      .flatMap(([file, found]) => found.filter((text) => UNDER_WAY.test(text)).map((text) => `${file}:${text}`));

    expect(named, 'Un estado en curso dice qué pasa, sin nombrar a ronin (AGENTS.md, «El tono»).').toEqual([]);
  });
});

describe('what ronin writes in the repositories', () => {
  it.each(WRITERS)('does not name it: %s', (file) => {
    expect(namesInFile(resolve(ROOT, file)), 'Un texto que va a un repositorio nombra a ronin (AGENTS.md, «El tono»).').toEqual([]);
  });

  it('finds the name in a text, and not in a hidden mark, a branch, a file, a key or the log', () => {
    const named = namesIn("const a = 'Lo creó una persona desde el tablero de ronin.'; const b = `ronin hizo ${n} rondas`;");
    const allowed = namesIn(
      [
        'const a = `<!-- ronin:work --> Listo, en la rama ronin/12/slice-1`;',
        "const b = 'cambió el ronin.app.json del repositorio';",
        "const c = m.from === 'ronin';",
        "log.info('ronin lo mergeó solo');",
        '// tone: keep, an answer to the agent.',
        "const d = 'ronin lo sube después';",
      ].join('\n'),
    );

    expect(named).toHaveLength(2);
    expect(allowed).toEqual([]);
  });
});
