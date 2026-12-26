// The page as it is now, copied at once: what the report does to the chat
// comes after. It isn't drawn until capture.ts, which loads later.

export interface PageCopy {
  node: HTMLElement;
  width: number;
  height: number;
  // How far the page was scrolled, on a phone.
  top: number;
}

export function copyPage(): PageCopy | null {
  const shell = document.getElementById('shell');
  if (!shell) return null;

  const { width, top } = shell.getBoundingClientRect();
  const node = shell.cloneNode(true) as HTMLElement;
  // A copy starts each scroller at its top: what was in sight goes back there.
  const from = shell.querySelectorAll<HTMLElement>('*');
  const to = node.querySelectorAll<HTMLElement>('*');
  from.forEach((el, i) => {
    if (el.scrollTop > 0) for (const child of to[i]!.children) if (child instanceof HTMLElement) child.style.translate = `0 ${-el.scrollTop}px`;
  });

  return { node, width, height: Math.min(innerHeight, Math.max(1, shell.offsetHeight)), top: Math.min(0, top) };
}
