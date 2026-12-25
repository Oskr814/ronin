import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { refresh, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { short } from '@ui/time.js';
import { Description } from './components/Project/Description.js';
import { Head } from './components/Project/Head.js';
import { Issues } from './components/Project/Issues.js';
import { delegable, type ProjectPage } from './components/Project/model.js';

// A tracker's project (#954): a JIRA epic, a Linear project, a GitHub
// milestone or parent issue. Its issues, with what each is in the tracker
// and in ronin, and its description. The first version sees and follows.

const EVERY_MS = 60_000;
type Tab = 'issues' | 'desc';

export const projectKey = (id: string) => ['project', id];

export function Project({ id }: { id: string }) {
  const shell = useShell();
  const words = useWords();
  const n = /^project:(\d+)$/.exec(id)?.[1] ?? '';
  const [kept, setTab] = useViewState<{ id: string; tab: Tab }>('project', { id, tab: 'issues' });
  const tab = kept.id === id ? kept.tab : 'issues';
  const query = useQuery({
    queryKey: projectKey(id),
    queryFn: () => ok(client.api.projects[':n'].$get({ param: { n } })).then((d): ProjectPage => d.project),
    refetchInterval: (q) => (q.state.data?.order?.state === 'ordering' ? 2_000 : EVERY_MS),
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);
  // 1 and 2 go from tab to tab, outside of what's written.
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '1') setTab({ id, tab: 'issues' });
      if (e.key === '2') setTab({ id, tab: 'desc' });
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [id, setTab]);

  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setMarked(new Set()), [id]);

  const p = query.data;
  if (!p) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? query.error.message : null;
    return <div className="today pd">{error ? <p className="bad">{error}</p> : <div className="empty">Cargando…</div>}</div>;
  }
  // What was marked and can still be delegated, as the page was last read.
  const chosen = p.issues.filter((i) => marked.has(i.item) && delegable(i));
  const tabs: Array<[Tab, string, number | null]> = [
    ['issues', capital(words(p.repo).issue.many), p.issues.length],
    ['desc', capital(p.term.one), null],
  ];
  return (
    <>
      <Head
        p={p}
        marking={chosen.length > 0}
        onImported={() => {
          void query.refetch();
          void refresh();
        }}
      />
      <div className="doctabs" role="tablist">
        {tabs.map(([k, label, count]) => (
          <button key={k} className="doctab" role="tab" aria-selected={tab === k} onClick={() => setTab({ id, tab: k })}>
            {label}
            {count !== null ? <span className="c">{count}</span> : null}
          </button>
        ))}
        <span className="keys">
          <kbd>1</kbd>–<kbd>{tabs.length}</kbd> pestaña
        </span>
        <span className="src">leído hace {short(Date.now() - Date.parse(p.readAt))}</span>
      </div>
      <div className="doc" id="doc">
        {tab === 'issues' ? <Issues p={p} chosen={chosen} onMark={setMarked} onRead={() => void query.refetch()} /> : <Description p={p} />}
      </div>
    </>
  );
}
