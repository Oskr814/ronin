// A Mermaid diagram of a rendered Markdown file (#772), to look around: it
// starts fitted to the width, and it zooms (the buttons, Ctrl or ⌘ and the
// wheel, a double click) and pans (dragging), or goes full screen. Plain
// DOM: the diagrams are drawn after React renders the text (MdView.tsx).

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const STEP = 1.25;
// The view's height, fitted: no taller than this share of the window.
const MAX_VIEW_VH = 0.7;
const MIN_VIEW_PX = 160;

export interface PanZoom {
  scale: number;
  x: number;
  y: number;
}

// Zooming to `next` around the point (px, py) of the view: that point stays put.
export function zoomAt(at: PanZoom, next: number, px: number, py: number): PanZoom {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
  const k = scale / at.scale;

  return { scale, x: px - (px - at.x) * k, y: py - (py - at.y) * k };
}

// The whole diagram in the view, never bigger than its own size, centered,
// with a margin around it.
export const FIT_MARGIN = 16;
export function fitted(size: { w: number; h: number }, view: { w: number; h: number }): PanZoom {
  const scale = Math.min(1, (view.w - 2 * FIT_MARGIN) / size.w, (view.h - 2 * FIT_MARGIN) / size.h);

  return { scale, x: (view.w - size.w * scale) / 2, y: (view.h - size.h * scale) / 2 };
}

function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn-s';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

// The figure for `svg`, drawn at its own size `size` (its viewBox).
export function panZoomFigure(svg: SVGSVGElement, drawnAt: { w: number; h: number }): HTMLElement {
  const size = { ...drawnAt };
  const figure = document.createElement('div');
  figure.className = 'mmd';
  const view = document.createElement('div');
  view.className = 'mmd-view';
  view.tabIndex = 0;
  view.setAttribute('aria-label', 'Diagrama: arrastra para moverlo, Ctrl y la rueda para acercarlo');
  const pane = document.createElement('div');
  pane.className = 'mmd-pane';
  svg.style.maxWidth = 'none';
  svg.style.width = `${Math.ceil(size.w)}px`;
  svg.style.height = `${Math.ceil(size.h)}px`;
  pane.append(svg);
  view.append(pane);

  let at: PanZoom = { scale: 1, x: 0, y: 0 };
  const level = document.createElement('span');
  level.className = 'mmd-level';
  const show = () => {
    pane.style.transform = `translate(${at.x}px, ${at.y}px) scale(${at.scale})`;
    level.textContent = `${Math.round(at.scale * 100)} %`;
  };
  const viewSize = () => ({ w: view.clientWidth, h: view.clientHeight });
  const center = () => {
    const v = viewSize();
    return [v.w / 2, v.h / 2] as const;
  };
  // Mermaid's own box can be narrower than what it drew (an ER diagram's
  // last table): once on the page, the box is what it really covers.
  let measured = false;
  const measure = () => {
    if (measured || !svg.isConnected) return;
    measured = true;
    try {
      const box = svg.getBBox();
      if (!(box.width > 0) || !(box.height > 0)) return;
      const pad = 8;
      const x = Math.min(box.x - pad, Number(svg.viewBox.baseVal?.x ?? 0));
      const y = Math.min(box.y - pad, Number(svg.viewBox.baseVal?.y ?? 0));
      size.w = Math.max(size.w, box.x + box.width + pad - x);
      size.h = Math.max(size.h, box.y + box.height + pad - y);
      svg.setAttribute('viewBox', `${x} ${y} ${size.w} ${size.h}`);
      svg.style.width = `${Math.ceil(size.w)}px`;
      svg.style.height = `${Math.ceil(size.h)}px`;
    } catch {
      // Not drawn yet: its own box stays.
      measured = false;
    }
  };
  // Fitted, the view as tall as the diagram needs at the width it has.
  const fit = () => {
    measure();
    if (!document.fullscreenElement) {
      const scale = Math.min(1, ((view.clientWidth || size.w) - 2 * FIT_MARGIN) / size.w);
      view.style.height = `${Math.max(MIN_VIEW_PX, Math.min(size.h * scale + 2 * FIT_MARGIN, window.innerHeight * MAX_VIEW_VH))}px`;
    } else view.style.height = '';
    at = fitted(size, viewSize());
    show();
  };
  const zoom = (factor: number, px?: number, py?: number) => {
    const [cx, cy] = center();
    at = zoomAt(at, at.scale * factor, px ?? cx, py ?? cy);
    show();
  };

  const tools = document.createElement('div');
  tools.className = 'mmd-tools';
  tools.append(
    button('−', 'Alejar', () => zoom(1 / STEP)),
    level,
    button('+', 'Acercar', () => zoom(STEP)),
    button('Ajustar', 'Ver el diagrama entero', fit),
    button('1:1', 'Tamaño real', () => {
      const [cx, cy] = center();
      at = zoomAt(at, 1, cx, cy);
      show();
    }),
    button('Pantalla completa', 'Verlo en toda la pantalla', () => {
      if (document.fullscreenElement === figure) void document.exitFullscreen();
      else void figure.requestFullscreen?.();
    }),
  );
  figure.append(tools, view);

  // Ctrl or ⌘ and the wheel zoom where the pointer is; the wheel alone scrolls the page.
  view.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey && !document.fullscreenElement) return;
      e.preventDefault();
      const r = view.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false },
  );
  view.addEventListener('dblclick', (e) => {
    const r = view.getBoundingClientRect();
    zoom(e.shiftKey ? 1 / 2 : 2, e.clientX - r.left, e.clientY - r.top);
  });
  let drag: { id: number; x: number; y: number } | null = null;
  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // A drag moves the diagram, it doesn't select its text.
    e.preventDefault();
    view.focus();
    drag = { id: e.pointerId, x: e.clientX - at.x, y: e.clientY - at.y };
    view.setPointerCapture(e.pointerId);
    view.classList.add('grabbing');
  });
  view.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    at = { ...at, x: e.clientX - drag.x, y: e.clientY - drag.y };
    show();
  });
  const release = () => {
    drag = null;
    view.classList.remove('grabbing');
  };
  view.addEventListener('pointerup', release);
  view.addEventListener('pointercancel', release);
  view.addEventListener('keydown', (e) => {
    if (e.key === '+' || e.key === '=') zoom(STEP);
    else if (e.key === '-') zoom(1 / STEP);
    else if (e.key === '0') fit();
    else return;
    e.preventDefault();
  });
  figure.addEventListener('fullscreenchange', () => requestAnimationFrame(fit));

  // Fitted once it's on the page and has a width.
  requestAnimationFrame(fit);

  return figure;
}
