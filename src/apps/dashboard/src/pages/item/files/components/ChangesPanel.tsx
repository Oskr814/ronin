import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { showDoc, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ThreadMsg } from './ThreadMsg.js';
import { chooseCommit, type CommitFrom } from '../commits.js';
import { changeThread } from '../ronin.js';
import { changeGoing, currentRound, usePrChanges, type PrChange } from '../changes.js';
import { ChangeActions, changesShown } from './ChangeActions.js';

// The changes asked of a PR's companion (#898, part 6), in the preview's panel:
// what was asked and what ronin did, each one a commit in the PR's workshop
// that the preview shows; and, for their owner, undoing the last,
// discarding them or sending them. They're asked on lines of a file (a
// «Cambio») or from the chat over the preview, not here: without changes,
// the panel isn't shown. In Archivos, the list of what was asked of ronin
// takes its place (#960).

const STATUS: Partial<Record<PrChange['status'], string>> = {
  nothing: 'Sin cambios',
  undone: 'Deshecho',
};

// Archivos on that commit, from its top: from the preview's panel too. Closed,
// the whole PR goes back to `from`, the thread it was opened from.
export function showCommit(item: string, sha: string, from: CommitFrom | null = null): void {
  chooseCommit(item, sha, from);
  showDoc(item, 'files');
  const diffs = document.getElementById('fdiffs');
  if (diffs) diffs.scrollTop = 0;
}

// A change: what was asked, as a message of its own, and what ronin did.
// On its lines (#960), where it was asked goes without saying.
export function ChangeMsgs({ c, repo, item, onLines = false }: { c: PrChange; repo: string; item: string; onLines?: boolean }) {
  const lines = c.path && !onLines ? `${c.path}${c.from && c.to ? (c.from === c.to ? `:${c.to}` : `:${c.from}–${c.to}`) : ''}` : null;
  const made = [c.commitSha && `${c.files.length} ${c.files.length === 1 ? 'archivo' : 'archivos'}`, STATUS[c.status]].filter(Boolean).join(' · ');
  // Not sent yet, its commit opens in Archivos (#946).
  const sha = c.commitSha?.slice(0, 7);

  return (
    <>
      <ThreadMsg login={c.askedBy} at={c.askedAt}>
        <div className="md">
          <p>{c.request}</p>
        </div>
        {lines && <p className="m mono">{lines}</p>}
      </ThreadMsg>
      {changeGoing(c) ? (
        <ThreadMsg login={null} busy={c.status === 'pending' ? 'en cola…' : 'haciendo el cambio…'} />
      ) : (
        <ThreadMsg login={null}>
          {c.status === 'failed' ? <p className="bad">No se pudo hacer{c.error ? `: ${c.error}` : ''}.</p> : c.reply && <Md text={c.reply} repo={repo} />}
          {(sha || made) && (
            <p className="m">
              {sha && c.status === 'done' ? (
                <button
                  type="button"
                  className="link mono"
                  title="Ver el commit"
                  onClick={() => showCommit(item, c.commitSha!, c.path ? { path: c.path, thread: changeThread(c.id) } : null)}
                >
                  {sha}
                </button>
              ) : (
                sha && <span className="mono">{sha}</span>
              )}
              {sha && made && <span className="mono"> · </span>}
              {made && <span className="mono">{made}</span>}
            </p>
          )}
        </ThreadMsg>
      )}
    </>
  );
}

export function ChangesPanel({ item, repo, can }: { item: string; repo: string; can: boolean }) {
  const w = useWords()(repo);
  const { data } = usePrChanges(item, true);
  const round = currentRound(data);
  const done = round.filter((c) => c.status === 'done');
  // Kept apart by ronin (#1028): they show until someone decides.
  const kept = (data?.changes ?? []).filter((c) => c.status === 'kept');
  if (!changesShown(data)) return null;

  return (
    <details className="dthread chg-panel" open aria-label="Cambios pedidos a ronin">
      <summary>
        <span>Cambios pedidos a ronin</span>
        {done.length > 0 && (
          <span className="n">
            {done.length} sin enviar {w.change.to}, ya en la preview
          </span>
        )}
        {kept.length > 0 && <span className="n warn">{kept.length === 1 ? '1 apartado' : `${kept.length} apartados`} en otra rama</span>}
      </summary>
      {[...kept, ...round].map((c) => (
        <ChangeMsgs key={c.id} c={c} repo={repo} item={item} />
      ))}
      <ChangeActions item={item} repo={repo} can={can} />
    </details>
  );
}
