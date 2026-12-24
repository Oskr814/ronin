import { repoShort } from '@apps/dashboard/src/shell/state.js';

// Where an issue of another tracker is worked, among its workspace's repos
// (#699). With none picked yet, it says so: it never starts on the first one.
export function RepoPick({ repos, value, onPick }: { repos: string[]; value: string; onPick: (repo: string) => void }) {
  return (
    <label className="field">
      <span>Repositorio</span>
      <select id="dlg-repo" value={value} onChange={(e) => onPick(e.target.value)}>
        {!value && <option value="">Elegir…</option>}
        {repos.map((r) => (
          <option key={r} value={r}>
            {repoShort(r)}
          </option>
        ))}
      </select>
    </label>
  );
}
