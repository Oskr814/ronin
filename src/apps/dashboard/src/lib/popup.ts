import { useEffect, useRef, useState } from 'react';

// A dropdown that only shows something (a chip's detail, the runner in the
// status bar): its button opens it, and a click outside or Escape closes it.
// `ref` goes on what holds both the button and the dropdown.
export function usePopup<E extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<E>(null);

  useEffect(() => {
    if (!open) return;

    const onClick = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);

    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return { open, toggle: () => setOpen((was) => !was), show: () => setOpen(true), ref };
}
