import { getDb } from '@platform/db/db.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { ALL_RUNS, instructionHistory, MAX_INSTRUCTION, readSkills, saveInstruction, SKILL_FLOWS } from '@platform/agents/skills.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { record, SettingsError } from './settings.js';

// Ajustes → Workspaces → <workspace> → Skills (#739): ronin's skills, what
// each does and which tasks use it, and the instructions the workspace adds
// to each, with every version. The skill itself is read-only here: it comes
// with ronin.

export async function skillsView(slug: string) {
  const db = getDb();
  if (!db) throw new SettingsError('las indicaciones de las skills viven en la base de datos: hace falta DATABASE_URL', { status: 409 });
  if (!(await workspaceBySlug(db, slug))) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const [skills, history] = await Promise.all([readSkills(PLUGIN_DIR), instructionHistory(db, slug)]);
  const versionsOf = (skill: string) => history.filter((i) => i.skill === skill);
  const grouped = new Set(SKILL_FLOWS.flatMap(([, names]) => names));

  return {
    all: { skill: ALL_RUNS, versions: versionsOf(ALL_RUNS) },
    flows: [
      ...SKILL_FLOWS.map(([flow, names]) => ({ flow, skills: skills.filter((s) => names.includes(s.name)) })),
      { flow: 'Otras', skills: skills.filter((s) => !grouped.has(s.name)) },
    ]
      .filter((f) => f.skills.length)
      .map((f) => ({ flow: f.flow, skills: f.skills.map((s) => ({ ...s, versions: versionsOf(s.name) })) })),
  };
}

export async function saveSkillInstruction(login: string, slug: string, body: Record<string, unknown>) {
  const db = getDb();
  if (!db) throw new SettingsError('las indicaciones de las skills viven en la base de datos: hace falta DATABASE_URL', { status: 409 });
  if (!(await workspaceBySlug(db, slug))) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const skill = typeof body.skill === 'string' ? body.skill : '';
  const text = typeof body.text === 'string' ? body.text : '';
  const known = skill === ALL_RUNS || (await readSkills(PLUGIN_DIR)).some((s) => s.name === skill);
  if (!known) throw new SettingsError('Esa skill no existe.');
  if (text.trim().length > MAX_INSTRUCTION) throw new SettingsError(`Las indicaciones pueden tener hasta ${MAX_INSTRUCTION} caracteres.`);
  const saved = await saveInstruction(db, { workspace: slug, skill, text, by: login });
  if (saved)
    await record({
      login,
      what: `Skills · ${slug} · ${skill === ALL_RUNS ? 'todas las corridas' : skill}`,
      from: saved.version > 1 ? `versión ${saved.version - 1}` : 'sin indicaciones',
      to: saved.text ? `versión ${saved.version}` : 'sin indicaciones',
    });

  return skillsView(slug);
}
