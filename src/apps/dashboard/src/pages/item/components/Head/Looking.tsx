import { useState } from 'react';
import { isSlowLook, useShellVersion } from '@apps/dashboard/src/shell/hooks.js';
import type { ItemPage } from '@apps/dashboard/src/pages/item/model.js';

// Its source is taking a while to answer: a line over the head says it while
// the page shows what it had, and runs to its end when the read lands. With
// nothing to show yet, the tab's skeleton says it. In words for a screen reader.
export function Looking({ v }: { v: ItemPage }) {
  useShellVersion();
  const slow = isSlowLook(v.item.id) && Boolean(v.detail?.data);
  const [line, setLine] = useState<'none' | 'on' | 'end'>('none');
  if (slow && line !== 'on') setLine('on');
  if (!slow && line === 'on') setLine('end');

  return (
    <div className="loadbar">
      {slow && (
        <span className="sr" role="status">
          Actualizando…
        </span>
      )}
      {line !== 'none' && (
        <div
          className={`line${line === 'end' ? ' end' : ''}`}
          aria-hidden="true"
          onTransitionEnd={(e) => {
            if (line === 'end' && e.propertyName === 'opacity') setLine('none');
          }}
        />
      )}
    </div>
  );
}
