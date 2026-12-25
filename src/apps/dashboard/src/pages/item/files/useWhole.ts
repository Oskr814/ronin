import { useLayoutEffect, useRef } from 'react';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { useShellVersion } from '@apps/dashboard/src/shell/hooks.js';
import { closeWhole, openWhole, wholeOf, type Whole } from '@apps/dashboard/src/shell/state.js';
import type { useFileNav } from './useFileNav.js';

interface Args {
  key: string;
  headSha: string | undefined;
  nav: Pick<ReturnType<typeof useFileNav>, 'go' | 'now'>;
  setTree(on: boolean): void;
}

// The file shown whole in the place of the diffs (#1146), and going to a file
// of the changes, which closes it. Closed any other way (Volver, Esc, the
// browser's Back), the diffs go back to the one that was being read.
export function useWhole({ key, headSha, nav, setTree }: Args) {
  useShellVersion();
  const whole = headSha ? wholeOf(key) : null;
  const shown = Boolean(whole);
  const was = useRef(shown);
  const went = useRef(false);

  const showWhole = (to: Whole) => {
    const other = to.path !== whole?.path || to.sha !== whole.sha;
    openWhole(key, to);
    if (!other) return;

    // On a phone the tree covers it.
    if (isMobile()) setTree(false);
    document.getElementById('fdiffs')?.scrollTo(0, 0);
  };
  const go: typeof nav.go = (...to) => {
    went.current = shown;
    closeWhole(key);
    nav.go(...to);
  };

  useLayoutEffect(() => {
    const closed = was.current && !shown;
    was.current = shown;
    if (!closed) return;

    const at = nav.now();
    if (at && !went.current) nav.go(at);
    went.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  return { whole, showWhole, go };
}
