import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Event, Icon, When } from '@apps/dashboard/src/pages/item/Timeline.js';
import type { Thread } from './model.js';
import { useExpanded } from './useExpanded.js';

// A review thread: resolved ones start folded, like on GitHub.
export function ThreadEntry({ t, repo }: { t: Thread; repo: string }) {
  const [toggled, set] = useExpanded();
  const key = `t:${t.url}`;
  const open = t.isResolved ? toggled.has(key) : !toggled.has(key);
  // The end of the path is what tells files apart: the last two parts, the whole one on hover.
  const parts = (t.path ?? 'archivo').split('/');
  const where = `${parts.length > 2 ? '…/' : ''}${parts.slice(-2).join('/')}${t.line ? `:${t.line}` : ''}`;
  const first = t.comments[0]!;
  return (
    <Event
      className="thread"
      node={<Icon name="thread" />}
      line={
        <>
          <b>{first.author || 'alguien'}</b> comentó en{' '}
          <span className="ev-path" title={t.path ?? ''}>
            {where}
          </span>
          <When at={first.createdAt} url={first.url} />
          {t.isResolved && <span className="ev-state">resuelto</span>}
          {t.isOutdated && <span className="ev-state">desactualizado</span>}
        </>
      }
    >
      <details
        className="ev-box"
        open={open}
        onToggle={(e) => {
          const now = e.currentTarget.open;
          if (now !== open) set(key, now === t.isResolved);
        }}
      >
        <summary>
          {t.comments.length} {t.comments.length === 1 ? 'comentario' : 'comentarios'}
        </summary>
        {t.comments.map((c, i) => (
          <div key={c.url || i} className="tc">
            <div className="tc-head">
              <b>{c.author || 'alguien'}</b>
              <When at={c.createdAt} url={c.url} />
            </div>
            <Md text={c.body} repo={repo} />
          </div>
        ))}
      </details>
    </Event>
  );
}
