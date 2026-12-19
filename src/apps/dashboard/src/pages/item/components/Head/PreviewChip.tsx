import { useQuery } from '@tanstack/react-query';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { enterUrl } from '@apps/dashboard/src/lib/live.js';
import { PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import { useSession, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { Preview } from '@apps/dashboard/src/pages/item/Preview.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { ChipMenu } from '../Item/ChipMenu.js';

// The preview in the head (#1082), where its tab was: a chip that says how
// it is, its name opening the app once it's up, and ▾ with what the tab
// showed (the URL, who to log in as, the data) and Bajar. On its way up or
// down, the chip spins.

const GOING = ['queued', 'running'];
const PANEL = { className: 'pvpop', width: 480 };
const CHIP_ID = 'pvchip';

type Up = ItemView['item']['preview'];

export function previewChip(preview: Up, last: ItemCommand | undefined): { cls: string; label: string } {
  const paused = Boolean(preview?.paused);
  const up = paused ? undefined : preview;
  if (up?.preparing) return { cls: 'run', label: 'preview lista, preparando los datos' };
  if (up) return { cls: 'ok', label: 'preview lista' };
  if (last && GOING.includes(last.status))
    return { cls: 'run', label: last.kind === 'preview-stop' ? 'bajando la preview…' : paused ? 'reanudando la preview…' : 'levantando la preview…' };
  if (paused) return { cls: 'idle', label: 'preview pausada' };
  if (last?.status === 'failed') return { cls: 'crit', label: 'la preview no levantó' };

  return { cls: 'idle', label: 'preview abajo' };
}

// Its panel opened from elsewhere on the page (a change asked from the preview's chat, in Archivos).
export function showPreview(): void {
  const open = document.querySelector<HTMLButtonElement>(`#${CHIP_ID} button[aria-haspopup]`);
  if (open?.getAttribute('aria-expanded') !== 'true') open?.click();
}

export function PreviewChip({ v, pick }: { v: ItemView; pick: (action: Action) => void }) {
  const session = useSession();
  const { item } = v;
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const last = (commands ?? []).find((c) => PREVIEW_COMMANDS.includes(c.kind));
  const up = item.preview && !item.preview.paused ? item.preview : undefined;
  const { cls, label } = previewChip(item.preview, last);
  // Its chat comes along, as the tab's URL did (#752).
  const href = up && /^https?:\/\//.test(up.url) ? (up.live ? enterUrl(up.live.id) : up.url) : undefined;
  const stop = session.can(item.repo, 'acciones') ? v.detail.data?.actions?.find((a) => a.id === 'preview-stop') : undefined;

  return (
    <ChipMenu id={CHIP_ID} cls={cls} label={label} name="La preview" href={href} live={cls === 'run'} panel={PANEL}>
      <Preview v={v} pick={pick} />
      {(stop || href) && (
        <div className="acts">
          {stop && (
            <button type="button" className="btn-s" onClick={() => pick(stop)}>
              Bajar
            </button>
          )}
          <span className="sp" />
          {href && (
            <a className="btn-s primary" href={href} target="_blank" rel="noopener">
              Abrir ↗
            </a>
          )}
        </div>
      )}
    </ChipMenu>
  );
}
