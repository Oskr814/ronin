import { useMemo, useRef } from 'react';
import type { CardCalls, Latest } from './types.js';

// What the cards call, the same functions on every drawing and always
// acting with what's true now (#504): a card is drawn again only when
// something of its own changed, and one left as it was would act with
// what was true when it was drawn. `latest` is set on every drawing.
export function useCardCalls() {
  const latest = useRef<Latest | null>(null);
  const calls = useMemo<CardCalls>(() => {
    const now = () => latest.current!;
    return {
      setComp: (c) => now().ctx.setComp(c),
      openComposer: (spot) => now().ctx.openComposer(spot),
      focus: () => now().ctx.focus(),
      send: (how) => now().ctx.send(how),
      askRonin: async () => now().ctx.askRonin?.(),
      resolve: (id, resolved) => now().ctx.resolve(id, resolved),
      deletePending: (id) => now().ctx.deletePending(id),
      showMore: (path, at, more) => now().ctx.showMore(path, at, more),
      suggest: () => now().ctx.suggest(),
      openWhole: (path) => now().openWhole(path),
      toggle: (file) => now().toggle(file),
      setViewed: (path, on) => now().setViewed(path, on),
    };
  }, []);

  return { latest, calls };
}
