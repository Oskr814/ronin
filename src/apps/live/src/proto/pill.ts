import type { View } from './types.js';

// Minimized: only ronin's seal, with a spinner on it while ronin works, and what's going on in its title.
export function pill(v: View | null, owner: boolean): string {
  const say = !v
    ? 'Prototipo con ronin'
    : v.working
      ? 'ronin está trabajando'
      : v.status === 'closed'
        ? 'Chat cerrado'
        : owner
          ? 'Pedir un cambio a ronin'
          : 'Prototipo con ronin';
  const mark = v?.working ? '<span class="dot live"></span>' : '';

  return `<button class="pill" data-a="max" title="${say} · Alt+Shift+R lo oculta" aria-label="${say}"><span class="seal">浪人</span>${mark}</button>`;
}
