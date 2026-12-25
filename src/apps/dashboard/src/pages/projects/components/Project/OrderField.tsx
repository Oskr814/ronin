import { useEffect, useRef, useState } from 'react';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { readOrder, type Found } from './order-api.js';
import { OrderMap } from './OrderMap.js';
import { shapeText, type PageIssue, type ProjectPage } from './model.js';

// The order they're done in, when delegating several: what will happen,
// what the person already knows of it, and the order itself for who wants
// to see it first. What they say goes with the reading; it doesn't replace it.
export function OrderField({
  p,
  going,
  repo,
  text,
  onText,
}: {
  p: ProjectPage;
  going: PageIssue[];
  repo: string;
  text: string;
  onText: (text: string) => void;
}) {
  const [found, setFound] = useState<{ text: string; waits: Found[] } | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fresh = found?.text === text;
  const ordered = going.map((i) => ({ ...i, waits: found?.waits.find((f) => f.item === i.item)?.waits ?? [] }));
  const [a, b] = going.map((i) => shortKey(i.key));

  // Closed, it stops asking; the reading goes on, for when they're delegated.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const now = new AbortController();
    leaving.current = now;
    return () => now.abort();
  }, []);

  async function read() {
    const { signal } = leaving.current;
    setReading(true);
    setError(null);
    try {
      const waits = await readOrder(p.id, going, repo, text, signal);
      setFound({ text, waits });
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }

  return (
    <section className="ofield" aria-label="Orden">
      <div className="h">
        <span>Orden</span>
        {found && fresh && !reading ? null : (
          <button className="link" disabled={reading} onClick={() => void read()}>
            {found ? 'Actualizar' : 'Ver antes de delegar'}
          </button>
        )}
      </div>
      <div className="box" aria-live="polite">
        {reading ? (
          <p>
            <span className="dot live" /> Revisando qué necesita cada uno. Se puede delegar sin esperar.
          </p>
        ) : found ? (
          <>
            <p className="shape">{shapeText(ordered, p.slots)}</p>
            {found.waits.length ? (
              <div className={fresh ? '' : 'old'}>
                <OrderMap p={p} issues={ordered} />
              </div>
            ) : null}
          </>
        ) : (
          <p>Antes de empezar se revisan juntos, y se hacen en el orden que corresponda. El que necesita a otro espera a que se mergee.</p>
        )}
        {error ? <p className="bad">No se pudo revisar: {error}</p> : null}
        <textarea
          rows={2}
          maxLength={2000}
          aria-label="Lo que ya sabes del orden"
          placeholder={`¿Ya conoces alguna dependencia? Por ejemplo: ${a} va antes que ${b}`}
          value={text}
          disabled={reading}
          onChange={(e) => onText(e.target.value)}
        />
        {text.trim() ? <small>Se respeta, y la revisión busca además las que falten.</small> : null}
      </div>
    </section>
  );
}
