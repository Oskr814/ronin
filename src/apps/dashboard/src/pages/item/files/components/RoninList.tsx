import { hhmm } from '@apps/dashboard/src/lib/format.js';
import { showDoc, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { Chip } from '@ui/components/Chip.js';
import { currentRound, usePrChanges } from '../changes.js';
import { linesLabel, roninGroups, type RoninEntry } from '../ronin.js';
import { ChangeActions } from './ChangeActions.js';
import { showCommit } from './ChangesPanel.js';

// What was asked of ronin in the PR (#960), behind the toolbar's «ronin · N»:
// by file, each question and change with its lines, its text and its state,
// and a click takes to its thread (one from the chat over the preview, to
// its commit, or to the preview while it has none). At its foot, what's done with the
// changes not sent yet; it takes the place of «Cambios pedidos a ronin».
interface Props {
  item: string;
  repo: string;
  entries: RoninEntry[];
  // The files in the order of the tree.
  order: string[];
  can: boolean;
  jump(entry: RoninEntry): void;
}

export function RoninList({ item, repo, entries, order, can, jump }: Props) {
  const w = useWords()(repo);
  const { data } = usePrChanges(item, true);
  const unsent = currentRound(data).filter((c) => c.status === 'done').length;

  return (
    <details className="dthread rn-panel" open aria-label="Preguntas y pedidos a ronin">
      <summary>
        <span>Preguntas y pedidos a ronin</span>
        {unsent > 0 && (
          <span className="n">
            {unsent} sin enviar {w.change.to}, ya en la preview
            {data?.keepsAt ? ` · si nadie los envía, a las ${hhmm(data.keepsAt)} pasan a una rama aparte` : ''}
          </span>
        )}
      </summary>
      <div className="rn-list">
        {roninGroups(entries, order).map(([path, list]) => (
          <div key={path ?? ''} className="rn-group">
            <div className="rn-file" title={path ?? undefined}>
              {path ?? 'Desde el chat de la preview'}
            </div>
            {list.map((e) => (
              <button
                key={e.id}
                type="button"
                className="rn-it"
                title={e.path ? 'Ir a su hilo' : e.commit ? 'Ver el commit' : 'Ir a la preview'}
                onClick={() => (e.path ? jump(e) : e.commit ? showCommit(item, e.commit) : showDoc(item, 'preview'))}
              >
                <span className="kindc">{e.kind}</span>
                <span className="rl">{e.path ? linesLabel(e) : 'preview'}</span>
                <span className="rt">{e.text}</span>
                <Chip tone={e.tone}>
                  {e.state}
                  {e.sha ? ` · ${e.sha}` : ''}
                </Chip>
              </button>
            ))}
          </div>
        ))}
      </div>
      <ChangeActions item={item} repo={repo} can={can} />
    </details>
  );
}
