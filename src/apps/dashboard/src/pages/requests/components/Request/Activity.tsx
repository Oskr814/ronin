import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { EntryView } from './Entry.js';
import { Now } from './Now.js';
import { Priority } from './Priority.js';

// A request's Actividad: what it waits on now, and everything that
// happened to it, oldest first.

export function Activity({ d }: { d: Detail }) {
  const { entries, untimed } = d.activity;
  return (
    <>
      <Priority d={d} />
      <Now d={d} />
      <ol className="pd-tl">
        {entries.map((e, i) => (
          <EntryView key={i} d={d} e={e} />
        ))}
        {untimed.map((ev, i) => (
          <EntryView key={`u${i}`} d={d} e={{ type: 'event', at: '', event: ev }} />
        ))}
      </ol>
    </>
  );
}
