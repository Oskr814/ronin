// What the chat writes with (#752): its icons and the words it puts together.

export const ICON = {
  min: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  side: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
  pick: '<svg class="i" viewBox="0 0 24 24"><path d="M4 4l7 17 2.5-7.5L21 11z"/></svg>',
  send: '<svg class="i" viewBox="0 0 24 24" style="stroke-width:2.2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  lock: '<svg class="i" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  ok: '<svg class="i" viewBox="0 0 24 24" style="stroke-width:2.2"><path d="M5 12l5 5 9-10"/></svg>',
};

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const md = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
export const fmt = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return t >= 60 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : `${t} s`;
};
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// «a» + «el …» is «al …».
export const toThe = (the: string) => (the.startsWith('el ') ? `al ${the.slice(3)}` : `a ${the}`);
export const ofThe = (the: string) => (the.startsWith('el ') ? `del ${the.slice(3)}` : `de ${the}`);

// Alt+Shift+R hides the chat, seal and all, and shows it again. By the key's
// place (code), not its letter: on a Mac, Alt changes the letter.
export const isHideShortcut = (e: KeyboardEvent) => e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyR';
