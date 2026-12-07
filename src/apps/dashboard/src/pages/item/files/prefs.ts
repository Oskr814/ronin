// What this browser keeps of Archivos: unified or side by side (a phone shows unified).

export const prefs: { mode: 'unified' | 'split' } = { mode: 'unified' };

try {
  prefs.mode = localStorage.getItem('ronin-diff-mode') === 'split' ? 'split' : 'unified';
} catch {
  /* sin storage */
}

export function saveDiffMode(m: 'unified' | 'split') {
  prefs.mode = m;
  try {
    localStorage.setItem('ronin-diff-mode', m);
  } catch {
    /* sin storage */
  }
}
