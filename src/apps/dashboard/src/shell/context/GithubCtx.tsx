import { capital } from '@apps/dashboard/src/lib/words.js';
import { useWords } from '../hooks.js';
import type { Item } from '../state.js';
import { githubUrl } from './model.js';

export function GithubCtx({ item }: { item: Item }) {
  const w = useWords()(item.repo);
  const url = githubUrl(item);
  if (!url) return null;
  return (
    <section>
      <h3>GitHub</h3>
      <dl className="kv">
        <dt>{item.kind === 'pr' ? capital(w.change.one) : 'Issue'}</dt>
        <dd>
          <a href={url} target="_blank" rel="noopener">
            {(item.kind === 'pr' ? w.change : w.issue).ref(item.number ?? '')} ↗
          </a>
        </dd>
      </dl>
    </section>
  );
}
