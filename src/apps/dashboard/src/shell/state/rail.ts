import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { changed, S } from './store.js';

// The sidebar folded to a rail of icons (#1077), remembered per browser.

const RAIL_KEY = 'ronin-rail';

try {
  S.rail = localStorage.getItem(RAIL_KEY) === '1';
} catch {
  /* sin storage */
}

export function toggleRail() {
  S.rail = !S.rail;
  try {
    localStorage.setItem(RAIL_KEY, S.rail ? '1' : '0');
  } catch {
    /* sin storage */
  }
  changed();
}

// The key [ folds it or unfolds it, and [p goes to the previous PR: it waits
// a moment for the p, and a p that comes later puts the sidebar back.
const RAIL_WAIT_MS = 300;
const pressed = { timer: 0, toggled: false };

function toggleNow() {
  clearTimeout(pressed.timer);
  pressed.timer = 0;
  pressed.toggled = true;
  toggleRail();
}

export function railKey(event: KeyboardEvent) {
  // A phone has no rail: its sidebar is a page of its own.
  if (event.repeat || isMobile()) return;

  if (pressed.timer) toggleNow();
  pressed.toggled = false;
  pressed.timer = window.setTimeout(toggleNow, RAIL_WAIT_MS);
}

// The [ was the first half of [p.
export function undoRailKey() {
  if (pressed.timer) clearTimeout(pressed.timer);
  else if (pressed.toggled) toggleRail();

  pressed.timer = 0;
  pressed.toggled = false;
}
