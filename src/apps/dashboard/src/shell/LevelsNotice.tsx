import { AGENT_NAME, LEVEL_NAME, type Level } from '../lib/levels.js';
import { openSettings, S } from './state.js';

// Above every page while a level's model is gone from its agent's account
// (#1137): the tasks of that level wait, the rest go on. An admin goes to
// the workspace's Agente y modelos to choose another one; the rest know
// whom to ask. That page says it itself.

const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} y ${words[words.length - 1]}` : (words[0] ?? ''));

export function LevelsNotice() {
  const workspaces = (S.snap?.integrations?.workspaces ?? []).filter((w) => w.waiting?.length);
  if (!workspaces.length) return null;
  if (S.page === 'ajustes' && S.aj.sec === 'workspaces' && S.aj.workspace) return null;

  const admin = Boolean(S.snap?.access.admin);
  const [first] = workspaces;
  const sentences = workspaces.map((w) => {
    const levels = list(w.waiting.map((l) => LEVEL_NAME[l.level as Level] ?? l.level));
    const models = [...new Set(w.waiting.map((l) => l.model))];
    const agent = AGENT_NAME[w.waiting[0].integration] ?? w.waiting[0].integration;

    return `Las tareas de ${w.waiting.length > 1 ? 'los niveles' : 'nivel'} ${levels} esperan en ${w.name}: ${list(models)} ya no ${models.length > 1 ? 'están' : 'está'} en la cuenta de ${agent}.`;
  });

  return (
    <div className="int-notice levels-notice" role="status">
      <span>
        {sentences.join(' ')} Las demás siguen.{admin ? '' : ' Un administrador elige otro modelo en Ajustes → Workspaces → Agente y modelos.'}
      </span>
      {admin ? (
        <button className="btn-s" onClick={() => openSettings('integraciones', 'modelos', null, null, first.slug)}>
          Elegir otro modelo
        </button>
      ) : null}
    </div>
  );
}
