// A menu's chevron, drawn: the fonts don't have ▾, and the one that drew it
// didn't match the text. Its color is the text's; open, it points up.
export function Chevron({ open = false }: { open?: boolean }) {
  return (
    <svg className={`chev-d${open ? ' up' : ''}`} viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2.5 3.75 5 6.25l2.5-2.5" />
    </svg>
  );
}
