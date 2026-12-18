import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TASK_TYPES } from '../config/settings.js';
import { ALL_RUNS, instructionsFor, NO_SKILL_TASKS, parseSkill, readSkills, SKILL_FLOWS, TASK_SKILL } from './skills.js';

const PLUGIN = join(import.meta.dirname, '../../../plugin');

describe('skills (#739)', () => {
  it('maps every task type to a skill of the plugin, and the dashboard groups every skill', async () => {
    const skills = await readSkills(PLUGIN);
    const names = skills.map((s) => s.name);

    expect(TASK_TYPES.filter((t) => !TASK_SKILL[t] && !NO_SKILL_TASKS.includes(t))).toEqual([]);
    expect([...new Set(Object.values(TASK_SKILL))].filter((s) => !names.includes(s))).toEqual([]);
    expect(names.filter((n) => !SKILL_FLOWS.some(([, group]) => group.includes(n)))).toEqual([]);
    expect(skills.find((s) => s.name === 'read-request')).toMatchObject({
      tasks: ['portal-request', 'portal-interview'],
      description: expect.stringContaining('pedido'),
    });
  });

  it('reads a skill’s front matter and body', () => {
    expect(parseSkill('---\nname: x\ndescription: Hace x.\n---\n\n# X\nCuerpo\n', 'y')).toEqual({ name: 'x', description: 'Hace x.', body: '# X\nCuerpo' });
    expect(parseSkill('# Sin front matter', 'y')).toEqual({ name: 'y', description: '', body: '# Sin front matter' });
  });

  it('gives a run its skill’s instructions and every run’s, with their versions', () => {
    const current = [
      { workspace: 'w', skill: ALL_RUNS, version: 2, text: 'Responde corto.', by: 'ana', at: '' },
      { workspace: 'w', skill: 'read-request', version: 5, text: 'Ofrece exportar a Excel.', by: 'ana', at: '' },
      { workspace: 'w', skill: 'implement', version: 1, text: 'Otra cosa.', by: 'ana', at: '' },
    ];

    const { line, used } = instructionsFor('portal-request', current);

    expect(line).toContain(
      '<<<WORKSPACE_INSTRUCTIONS_START>>>\nPara todas las corridas:\nResponde corto.\n\nPara la skill read-request:\nOfrece exportar a Excel.\n<<<WORKSPACE_INSTRUCTIONS_END>>>',
    );
    expect(used).toEqual([
      { skill: ALL_RUNS, version: 2 },
      { skill: 'read-request', version: 5 },
    ]);
    expect(instructionsFor('write-update', current.slice(1))).toEqual({ line: '', used: [] });
  });
});
