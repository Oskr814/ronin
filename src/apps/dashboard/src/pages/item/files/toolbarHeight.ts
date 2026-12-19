// How tall Archivos' toolbar is, for what goes right under it: each file's
// header, which stays there while its diff scrolls (app.css), and where going
// to a file leaves it. The toolbar wraps when the center is narrow (the chat
// beside it) or it has more to show, so its height is read, not assumed.

const VAR = '--ftool-h';
// One row of it, until it's read.
const ONE_ROW_PX = 48;

// The toolbar's ref: its height goes to the list it's in (#fdiffs).
export function measureToolbar(bar: HTMLElement | null): (() => void) | undefined {
  const list = bar?.parentElement;
  if (!bar || !list || typeof ResizeObserver === 'undefined') return;

  // Rounded down: a sliver under the toolbar, rather than the code showing between the two.
  const read = () => list.style.setProperty(VAR, `${Math.floor(bar.getBoundingClientRect().height)}px`);
  const resized = new ResizeObserver(read);
  read();
  resized.observe(bar);

  return () => resized.disconnect();
}

export const toolbarHeight = (list: HTMLElement): number => parseFloat(list.style.getPropertyValue(VAR)) || ONE_ROW_PX;
