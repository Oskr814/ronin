import { useWords } from '../hooks.js';
import { repoShort, S } from '../state.js';

// The previews up, in the status bar's dropdown.
export function Previews() {
  const words = useWords();
  const { previews } = S.snap!;

  return (
    <section>
      <h3>Previews arriba</h3>
      {previews.map((p, i) => (
        <div key={i} className="pv-row">
          <div>
            {p.appName} con {words(p.repo).change.ref(p.prNumber)}{' '}
            <span className="m">
              {repoShort(p.repo)}
              {p.preparing ? ', preparando datos' : ''}
            </span>
          </div>
          {/^https?:\/\//.test(p.url) ? (
            <a className="url" href={p.url} target="_blank" rel="noopener">
              {p.url.replace(/^https?:\/\//, '')}
            </a>
          ) : null}
        </div>
      ))}
      {previews.length ? null : <p className="note">Ninguna.</p>}
    </section>
  );
}
