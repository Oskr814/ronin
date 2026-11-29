import { useRepoColor, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { repoShort, when } from '@apps/dashboard/src/lib/format.js';
import { ago, useNow } from '@ui/time.js';
import type { Detail } from '@apps/dashboard/src/pages/meetings/model.js';
import { StatusChip } from '../StatusChip.js';

export function Head({ d }: { d: Detail }) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const now = useNow();
  return (
    <div className="head pd-head">
      <div className="crumb">
        <button className="link" onClick={() => shell.openMeetings()}>
          Reuniones
        </button>{' '}
        / <i style={{ background: repoColor(d.repo) }} />
        {repoShort(d.repo)}
      </div>
      <div className="row">
        <h1>
          {d.title} <span className="n">R-{d.number}</span>
        </h1>
      </div>
      <div className="state">
        <StatusChip m={d} />
        {d.at && <span>{when(d.at)}</span>}
        <span className="m">
          subida por {d.by} {ago(d.createdAt, now)}
        </span>
      </div>
    </div>
  );
}
