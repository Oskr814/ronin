// What a live session's proxy puts in the preview's pages (#752): the chat
// in an iframe over the app (/__ronin/chat), placed and sized as the chat
// asks, and pointing at an element of the page for a request. It talks to
// the chat by postMessage, only with its own origin. Plain JS, no build:
// it runs inside whatever app the preview is.
(() => {
  if (window.top !== window || document.getElementById('__ronin-live')) return;

  const ORIGIN = location.origin;
  // On a spec's prototype (#931), the chat reads and asks its own API.
  const api = document.currentScript && document.currentScript.dataset.api;
  const version = document.currentScript && document.currentScript.dataset.version;
  const PANEL = { w: 380, h: 620 };
  // Minimized: ronin's seal alone, round.
  const PILL = { w: 44, h: 44 };
  const frame = document.createElement('iframe');
  frame.id = '__ronin-live';
  frame.src = api ? `/__ronin/chat?api=${encodeURIComponent(api)}&v=${encodeURIComponent(version || '')}` : '/__ronin/chat';
  frame.title = api ? 'ronin · cambios en el prototipo' : 'ronin · chat de la preview';
  frame.setAttribute('allow', 'clipboard-write');
  // Minimized until the chat says otherwise; hidden (Alt+Shift+R) stays hidden in the tab's pages.
  const HIDDEN = '__ronin-live-hidden';
  const remembered = () => {
    try {
      return sessionStorage.getItem(HIDDEN) === '1';
    } catch {
      return false;
    }
  };
  const state = { open: false, left: false, hidden: remembered() };

  function place() {
    const small = window.innerWidth <= 760;
    const size = state.open ? PANEL : PILL;
    const w = state.open && small ? window.innerWidth - 16 : size.w;
    const h = state.open ? Math.min(size.h, window.innerHeight - (small ? 16 : 32)) : size.h;
    const gap = small ? 8 : 16;
    Object.assign(frame.style, {
      position: 'fixed',
      zIndex: '2147483000',
      bottom: `${gap}px`,
      [state.left ? 'left' : 'right']: `${gap}px`,
      [state.left ? 'right' : 'left']: 'auto',
      width: `${w}px`,
      height: `${h}px`,
      border: '0',
      background: 'transparent',
      colorScheme: 'normal',
      borderRadius: state.open ? '12px' : '999px',
      boxShadow: state.open ? '0 16px 48px rgba(0,0,0,.45)' : '0 6px 20px rgba(0,0,0,.35)',
      display: state.hidden ? 'none' : 'block',
    });
  }

  // By the key's place, not its letter: on a Mac, Alt changes the letter.
  const isHideShortcut = (event) => event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyR';

  function toggleHidden() {
    state.hidden = !state.hidden;
    try {
      sessionStorage.setItem(HIDDEN, state.hidden ? '1' : '0');
    } catch {
      // Without storage, it's hidden until the next page.
    }
    if (state.hidden) {
      stopPick(true);
      if (document.activeElement === frame) frame.blur();
    }
    place();
  }

  const send = (message) => frame.contentWindow && frame.contentWindow.postMessage({ ronin: true, ...message }, ORIGIN);
  const tellPage = () => send({ type: 'page', page: location.pathname + location.search });

  // --- pointing at an element ---

  let picking = false;
  let box = null;
  let tip = null;

  function label(el) {
    const tag = el.tagName.toLowerCase();
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().split('\n')[0].slice(0, 40);
    return `<${tag}>${text ? ` «${text}»` : ''}`;
  }

  function selector(el) {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      if (node.id) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const classes = [...node.classList].filter((c) => !/^(css|sc|jsx|svelte)-/.test(c)).slice(0, 2);
      parts.unshift(node.tagName.toLowerCase() + classes.map((c) => `.${CSS.escape(c)}`).join(''));
    }
    return parts.join(' > ');
  }

  // Where it comes from, when the framework's development build says:
  // React's fiber, Vue's component, Svelte's metadata.
  function source(el) {
    for (let node = el; node; node = node.parentElement) {
      const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
      if (fiberKey) {
        for (let f = node[fiberKey]; f; f = f.return) {
          const type = f.type;
          if (typeof type === 'function' || (type && typeof type === 'object' && type.render)) {
            const name = type.displayName || type.name || (type.render && (type.render.displayName || type.render.name));
            const src = f._debugSource;
            return { component: name || undefined, file: src ? `${src.fileName}:${src.lineNumber}` : undefined };
          }
        }
      }
      const vue = node.__vueParentComponent;
      if (vue && vue.type) return { component: vue.type.__name || vue.type.name || undefined, file: vue.type.__file || undefined };
      const svelte = node.__svelte_meta;
      if (svelte && svelte.loc) return { file: `${svelte.loc.file}:${svelte.loc.line}` };
    }
    return {};
  }

  function describe(el) {
    const from = source(el);
    const file = from.file ? from.file.replace(/^.*?\/(src|app|pages|components)\//, '$1/') : undefined;
    const tail = [from.component, file && file.split('/').pop()].filter(Boolean).join(' · ');
    return { label: `${label(el)}${tail ? ` · ${tail}` : ''}`, selector: selector(el), component: from.component, file };
  }

  function startPick() {
    if (picking) return;
    picking = true;
    box = document.createElement('div');
    Object.assign(box.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147482999',
      border: '2px solid #8ba3f0',
      background: 'rgba(139,163,240,.12)',
      borderRadius: '3px',
      display: 'none',
    });
    const tag = document.createElement('span');
    Object.assign(tag.style, {
      position: 'absolute',
      left: '-2px',
      top: '-24px',
      background: '#1f2744',
      color: '#e4e7f0',
      font: '11.5px ui-monospace, monospace',
      padding: '2px 6px',
      borderRadius: '4px',
      whiteSpace: 'nowrap',
    });
    box.appendChild(tag);
    tip = document.createElement('div');
    tip.textContent = 'Toca el elemento al que se refiere el cambio · Esc para salir';
    Object.assign(tip.style, {
      position: 'fixed',
      left: '50%',
      top: '12px',
      transform: 'translateX(-50%)',
      zIndex: '2147483001',
      background: '#1f2744',
      color: '#e4e7f0',
      font: '13px system-ui, sans-serif',
      padding: '6px 12px',
      borderRadius: '999px',
      boxShadow: '0 8px 24px rgba(0,0,0,.3)',
    });
    document.body.append(box, tip);
    document.documentElement.style.cursor = 'crosshair';
  }

  function stopPick(cancelled) {
    if (!picking) return;
    picking = false;
    box && box.remove();
    tip && tip.remove();
    box = tip = null;
    document.documentElement.style.cursor = '';
    if (cancelled) send({ type: 'pick-cancel' });
  }

  const target = (event) => (event.target instanceof Element && event.target !== frame ? event.target : null);

  document.addEventListener(
    'mousemove',
    (event) => {
      if (!picking) return;
      const el = target(event);
      if (!el) {
        box.style.display = 'none';
        return;
      }
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { display: 'block', left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
      box.firstChild.textContent = describe(el).label;
    },
    true,
  );

  for (const kind of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
    document.addEventListener(
      kind,
      (event) => {
        if (!picking) return;
        const el = target(event);
        if (!el) return;
        event.preventDefault();
        event.stopPropagation();
        if (kind !== 'click') return;
        const pick = describe(el);
        stopPick(false);
        tellPage();
        send({ type: 'picked', pick });
      },
      true,
    );
  }

  document.addEventListener(
    'keydown',
    (event) => {
      if (isHideShortcut(event)) {
        event.preventDefault();
        toggleHidden();
        return;
      }
      if (picking && event.key === 'Escape') {
        event.preventDefault();
        stopPick(true);
        return;
      }
      const el = event.target;
      const typing = el instanceof HTMLElement && (el.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(el.tagName));
      if (!typing && !state.hidden && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'e') send({ type: 'toggle-pick' });
    },
    true,
  );

  window.addEventListener('message', (event) => {
    if (event.origin !== ORIGIN || event.source !== frame.contentWindow || !event.data || !event.data.ronin) return;
    const data = event.data;
    if (data.type === 'layout') {
      state.open = Boolean(data.open);
      state.left = Boolean(data.left);
      place();
      tellPage();
    } else if (data.type === 'pick-start') startPick();
    else if (data.type === 'pick-stop') stopPick(false);
    else if (data.type === 'toggle-hidden') toggleHidden();
    else if (data.type === 'reload') location.reload();
    else if (data.type === 'back-spec') {
      // Opened from the spec's conversation: back to it.
      if (window.opener) window.close();
      else history.back();
    }
  });

  // The app's own navigation (a SPA): the chat knows which page the person is on.
  for (const fn of ['pushState', 'replaceState']) {
    const original = history[fn];
    history[fn] = function (...args) {
      const out = original.apply(this, args);
      tellPage();
      return out;
    };
  }
  window.addEventListener('popstate', tellPage);
  window.addEventListener('resize', place);

  place();
  const mount = () => document.body.appendChild(frame);
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
