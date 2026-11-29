import { useQuery } from '@tanstack/react-query';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { commandsKey, itemCommands, runsQuery } from '@apps/dashboard/src/shell/state.js';
import { familyOf, latestOfEach } from '@apps/dashboard/src/pages/item/Commands.js';

// What was asked of ronin on this issue or PR: an item's commands are its
// issue's and its PR's (the API reads both), each in its own tab. A work of
// another tracker has no number of its own: its tab takes all but its PR's.
// The same thing asked again is one entry, its latest: a preview asked,
// taken down and asked again is one (latestOfEach); Historial keeps them
// all. What came with words (an adjustment) is each in its place (#703).
export interface Asked {
  commands: ItemCommand[];
  runIds: string[];
  // Per command shown, how many times its kind was asked, when more than once.
  repeats: Map<string, string>;
}
export function useAsked(id: string, number: number | null, pr?: number): Asked {
  const { data } = useQuery({ queryKey: commandsKey(id), queryFn: async () => itemCommands(id), enabled: false });
  const { data: runs } = useQuery({ ...runsQuery(id), enabled: false });
  const all = (data ?? []).filter((c) => (number === null ? c.number !== pr : c.number === number));
  const commands = latestOfEach(all);
  const repeats = new Map<string, string>();
  for (const c of commands) {
    const same = all.filter((x) => familyOf(x) === familyOf(c));
    if (same.length > 1) repeats.set(c.id, repeated(same));
  }
  return { commands, runIds: (runs ?? []).map((r) => r.runId), repeats };
}

// «Pedida 3 veces y bajada 2»: what a kind asked again adds up to.
const times = (n: number) => (n === 1 ? 'una vez' : `${n} veces`);
function repeated(same: ItemCommand[]): string {
  const count = (...kinds: string[]) => same.filter((c) => kinds.includes(c.kind)).length;
  const kind = same[0]!.kind;
  if (kind.startsWith('preview')) {
    const [up, down] = [count('preview', 'preview-update'), count('preview-stop')];
    return [up && `Pedida ${times(up)}`, down && `${up ? 'bajada' : 'Bajada'} ${times(down)}`].filter(Boolean).join(' y ');
  }
  if (kind.startsWith('auto-merge')) {
    const [on, off] = [count('auto-merge-on'), count('auto-merge-off')];
    return [on && `Activado ${times(on)}`, off && `${on ? 'sacado' : 'Sacado'} ${times(off)}`].filter(Boolean).join(' y ');
  }
  return `Pedido ${times(same.length)}`;
}
