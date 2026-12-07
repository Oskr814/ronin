import { clock, Dot } from '@apps/dashboard/src/lib/runs.js';
import { useWords } from '../hooks.js';
import { Live } from '../Live.js';
import { type Item, MINUTE, S, showDoc, showRun } from '../state.js';

// While its test data is being prepared, the preview is up but not ready to
// try: the URL is shown as such, not as a link to open yet. While it moves
// to a new commit of the PR it still answers, on the commit it had.
export function Preview({ item, preview }: { item: Item; preview: NonNullable<Item['preview']> }) {
  const w = useWords()(item.repo);
  const left = preview.expiresAt ? Date.parse(preview.expiresAt) - Date.now() : null;
  const safe = /^https?:\/\//.test(preview.url);
  const host = preview.url.replace(/^https?:\/\//, '');
  return (
    <section>
      <h3>Preview</h3>
      <div className="pv">
        {preview.appName} con #{preview.prNumber}
        {preview.sha ? (
          <>
            {' '}
            en <span className="mono">{preview.sha.slice(0, 7)}</span>
          </>
        ) : null}
      </div>
      {preview.updating ? (
        <div className="pv-prep">
          <Dot cls="run" />
          <span>{`Actualizándose con el commit nuevo ${w.change.of}.`}</span>
        </div>
      ) : null}
      {preview.preparing ? (
        <>
          <div className="pv-prep">
            <Dot cls="run" />
            <span>{`Preparando los datos para probar ${w.change.the}. La URL queda lista cuando termine.`}</span>
          </div>
          {safe ? <span className="url off">{host}</span> : null}
        </>
      ) : safe ? (
        <a className="url" href={preview.url} target="_blank" rel="noopener">
          {host}
        </a>
      ) : null}
      {left !== null ? (
        <>
          <dl className="kv" style={{ marginTop: '8px' }}>
            <dt>Se pausa en</dt>
            <Live as="dd" until={preview.expiresAt!} text={clock(left)} />
          </dl>
          <div className="ttl">
            <span style={{ width: `${Math.max(0, Math.min(100, (left / (60 * MINUTE)) * 100))}%` }} />
          </div>
        </>
      ) : null}
      <p className="note">
        <button
          className="link"
          onClick={() => {
            // Its Preview tab (#518), on the item's page.
            showRun(item.id, S.runIdx[item.id] ?? 0, 'ficha');
            showDoc(item.id, 'preview');
          }}
        >
          Ver usuarios y datos →
        </button>
      </p>
    </section>
  );
}
