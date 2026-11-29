// What this browser keeps of Archivos: balloons or the Panel's column while
// presenting, and unified or side by side (a phone shows unified).

export type TourMode = 'bubble' | 'panel';

export const prefs: { tourMode: TourMode; mode: 'unified' | 'split' } = { tourMode: 'bubble', mode: 'unified' };

try {
  prefs.tourMode = localStorage.getItem('ronin-tour-mode') === 'panel' ? 'panel' : 'bubble';
} catch {
  /* sin storage */
}

try {
  prefs.mode = localStorage.getItem('ronin-diff-mode') === 'split' ? 'split' : 'unified';
} catch {
  /* sin storage */
}

export function saveTourMode(m: TourMode) {
  prefs.tourMode = m;
  try {
    localStorage.setItem('ronin-tour-mode', m);
  } catch {
    /* sin storage */
  }
}

export function saveDiffMode(m: 'unified' | 'split') {
  prefs.mode = m;
  try {
    localStorage.setItem('ronin-diff-mode', m);
  } catch {
    /* sin storage */
  }
}
