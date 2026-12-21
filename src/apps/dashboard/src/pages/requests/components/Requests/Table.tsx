import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { ago, useNow } from '@ui/time.js';
import { BugTag, impactLine, Mini, PriorityTag, repoShort, StatusChip, waitsLabel, type Row } from '@apps/dashboard/src/pages/requests/model.js';

// One page of the list: a row per request, which opens it.
export function Table({ shown }: { shown: Row[] }) {
  const shell = useShell();
  const session = useSession();
  const words = useWords();
  const now = useNow();
  const many = session.repos.length > 1;

  return (
    <table className="padm-t pd-t">
      <thead>
        <tr>
          <th></th>
          <th>Pedido</th>
          <th className="hide-m">Estado</th>
          <th className="hide-m">Espera a</th>
          <th className="hide-m hide-n">GitHub</th>
          <th className="hide-m hide-n">Último movimiento</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((p) => (
          <tr
            key={p.number}
            className={p.priority ? 'prio' : undefined}
            tabIndex={0}
            onClick={() => shell.openRequest(p.number)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') shell.openRequest(p.number);
            }}
          >
            <td className="pn">P-{p.number}</td>
            <td>
              <span className="tt">{p.title}</span>
              <PriorityTag p={p} />
              <BugTag p={p} />
              <small>
                {p.person} · {p.appName}
                {many ? ` · ${repoShort(p.repo)}` : ''}
                {p.priority ? ` · ${impactLine(p.priority)}` : ''}
              </small>
              <Mini p={p} />
              {/* On a phone (#1237) the state goes under the title: its own column pushed the page sideways. */}
              <span className="only-m pd-st">
                <StatusChip p={p} />
              </span>
            </td>
            <td className="hide-m">
              <StatusChip p={p} />
            </td>
            <td className="hide-m">
              {p.status === 'awaiting-dev' && session.can(p.repo, 'acciones') ? (
                <span className="pd-waits decide">{waitsLabel(p, words(p.repo), true)}</span>
              ) : (
                <span className="pd-waits">
                  {p.running && <Dot cls="live" />}
                  {waitsLabel(p, words(p.repo))}
                </span>
              )}
            </td>
            <td className="hide-m hide-n pd-gh">
              {p.issue ? `#${p.issue}` : p.work ? p.work.key : <span className="m">—</span>}
              {p.pr ? ` · ${capital(words(p.repo).change.one)} ${words(p.repo).change.ref(p.pr)}` : ''}
            </td>
            <td className="hide-m hide-n m">{ago(p.lastAt, now)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
