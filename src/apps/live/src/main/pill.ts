import { plural } from '../text.js';
import type { View } from './types.js';

// Minimized: only ronin's seal, with what's going on as a mark on it (a
// spinner while it works, how many files aren't sent) and said in its title.
export function pill(v: View | null, owner: boolean): string {
  const n = v?.files.length ?? 0;
  const say = !v
    ? 'Cambios con ronin'
    : v.working
      ? 'ronin está trabajando'
      : v.status === 'closed'
        ? 'Chat cerrado'
        : n
          ? plural(n, 'archivo sin enviar', 'archivos sin enviar')
          : owner
            ? 'Pedir un cambio a ronin'
            : 'Cambios con ronin';
  const mark = v?.working ? '<span class="dot live"></span>' : n && v?.status !== 'closed' ? `<span class="bd">${n}</span>` : '';

  return `<button class="pill" data-a="max" title="${say} · Alt+Shift+R lo oculta" aria-label="${say}"><span class="seal">浪人</span>${mark}</button>`;
}
