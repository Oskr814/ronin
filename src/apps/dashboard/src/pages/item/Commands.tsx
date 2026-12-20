import { useQuery } from '@tanstack/react-query';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { type ItemView, showRun, useMarkdown } from '@apps/dashboard/src/shell/hooks.js';
import { runsOf } from './model.js';
import { commandsKey, itemCommands, loadRuns, queryClient, trackerKeyOf } from '@apps/dashboard/src/shell/state.js';
import { RunDot } from '@apps/dashboard/src/lib/runs.js';
import { leadIcon } from '@apps/dashboard/src/lib/lead-icon.js';
import { short } from '@ui/time.js';

// What was asked of ronin on the item from the tablero (#446), under its
// activity: who asked for what, how it's going and what ronin answered —
// what used to be a comment and its reply on GitHub. The ones going on,
// and the last few that ended in the last day; each opens what ronin said.

const SHOWN = 3;
const RECENT_MS = 24 * 60 * 60 * 1000;

// `at`: what it was asked on, «#12», or the key of another tracker's work (ENG-12), which has no number.
const NAME: Record<string, (c: ItemCommand, at: string) => string> = {
  preview: (c, at) => `Preview${typeof c.args.app === 'string' ? ` de ${c.args.app}` : ''} en ${at}`,
  'preview-data': (c, at) => `Datos de la preview de ${at}`,
  'preview-stop': (c, at) => `Bajar la preview de ${at}`,
  'preview-update': (c, at) => `La preview de ${at} al último commit`,
  'preview-vars': (c, at) => `Variables de la preview de ${at}`,
  adjust: (c, at) => `Ajuste en ${at}`,
  'resolve-conflicts': (c, at) => `Resolver los conflictos de ${at}`,
  'auto-merge-on': (c, at) => `Auto-merge en ${at}`,
  'auto-merge-off': (c, at) => `Sacar el auto-merge de ${at}`,
  unblock: (c, at) => `Respuesta para destrabar ${at}`,
  spike: (c, at) => `Spike${typeof c.args.app === 'string' ? ` en ${c.args.app}` : ''} de ${at}`,
  prototype: (c, at) => `Prototipo${typeof c.args.app === 'string' ? ` de ${c.args.app}` : ''} para ${at}`,
  spec: (c, at) => `Spec${typeof c.args.app === 'string' ? ` de ${c.args.app}` : ''} para ${at}`,
  explore: (c, at) => `Exploración${typeof c.args.app === 'string' ? ` de ${c.args.app}` : ''} con el foco de ${at}`,
  answer: (c, at) => `Respuestas a sus preguntas en ${at}`,
  'issue-answers': (c, at) => `Respuestas a las preguntas de ${at}`,
  'internal-review': (c, at) => `La review interna de ${at}`,
  'retry-writes': (c, at) => `Reintentar las escrituras de ${at}`,
  'discard-writes': (c, at) => `Descartar las escrituras de ${at}`,
};
const STATE: Record<string, [string, string]> = {
  queued: ['open', 'en cola'],
  running: ['running', 'trabajando'],
  done: ['ok', 'listo'],
  failed: ['error', 'no se pudo'],
};
// The same thing asked again is one row, its latest: a PR's preview (up,
// down or moved to a new commit) or its auto-merge. What comes with the
// person's words (an adjustment, the answers to its questions) is a
// conversation, and is never left out (#703).
const FAMILY: Record<string, string> = { 'preview-stop': 'preview', 'preview-update': 'preview', 'auto-merge-off': 'auto-merge-on' };
const talked = (c: ItemCommand) => typeof c.args.text === 'string' && c.args.text.trim() !== '';
export const familyOf = (c: ItemCommand) => (talked(c) ? `said:${c.id}` : `${FAMILY[c.kind] ?? c.kind}:${c.number}`);
export function latestOfEach(list: ItemCommand[]): ItemCommand[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const key = familyOf(c);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
// `item`: the item's id, for the key of one without a number.
export const commandName = (c: ItemCommand, item?: string) => {
  const at = c.number !== null ? `#${c.number}` : ((item && trackerKeyOf(item)) ?? 'el issue');
  return NAME[c.kind] ? NAME[c.kind](c, at) : c.kind;
};

// What the server answered for something asked straight to ronin: under the
// item's activity at once, and its runs read again.
export function showCommand(id: string, command: ItemCommand | undefined): void {
  if (command) queryClient.setQueryData<ItemCommand[]>(commandsKey(id), (list) => [command, ...(list ?? []).filter((c) => c.id !== command.id)]);
  void loadRuns(id);
}

// The rows shown: the ones going on, and the last few that ended in the last day.
export const shownCommands = (list: ItemCommand[], now = Date.now()) =>
  latestOfEach(list)
    .filter((c, i) => c.status === 'queued' || c.status === 'running' || (i < SHOWN && now - Date.parse(c.finishedAt ?? c.createdAt) < RECENT_MS))
    .slice(0, SHOWN);

export function Commands({ v }: { v: ItemView }) {
  const id = v.item.id;
  // Kept with the item's runs (shell/state.ts readRuns); here only to follow them.
  const { data } = useQuery({ queryKey: commandsKey(id), queryFn: async () => itemCommands(id), enabled: false });
  const commands = shownCommands(data ?? []);
  if (!commands.length) return null;
  return (
    <div className="cmds" aria-label="Pedidos a ronin">
      {commands.map((c, i) => (
        <CommandRow key={c.id} c={c} first={i === 0} repo={v.item.repo} run={c.runId ? runsOf(v).findIndex((r) => r.runId === c.runId) : -1} item={v.item.id} />
      ))}
    </div>
  );
}

// `run`: where its run is among the item's, -1 when it has none (or it's
// older than what the item lists).
// `still`: under its run, which is the one that spins (#519).
export function CommandRow({
  c,
  first,
  repo,
  run,
  item,
  still = false,
  nested = false,
}: {
  c: ItemCommand;
  first: boolean;
  repo: string;
  run: number;
  item: string;
  still?: boolean;
  // Under the run that answered it (the history): its dot and name are the run's.
  nested?: boolean;
}) {
  const going = c.status === 'queued' || c.status === 'running';
  const [open, setOpen] = useState(false);
  // Whether the answer shown closed is cut: a preview's runs long, and
  // would push the item's tabs off the screen.
  const [cut, setCut] = useState(false);
  const clip = useRef<HTMLDivElement>(null);
  const [state, label] = STATE[c.status] ?? STATE.failed;
  const last = c.messages[c.messages.length - 1];
  // The last answer of the one going on, or of the latest; all of them, opened.
  const said = open ? c.messages : (going || first) && last ? [last] : [];
  useLayoutEffect(() => {
    if (!open) setCut(Boolean(clip.current && clip.current.scrollHeight > clip.current.clientHeight + 1));
  }, [open, last?.text]);
  const by = c.requestedBy === 'ronin' || c.kind === 'preview-update' ? 'ronin, por un push' : c.requestedBy;
  const more = open ? 'menos' : c.messages.length > 1 ? `${c.messages.length} respuestas` : cut ? 'ver todo' : '';
  return (
    <div className={`cmd ${c.status}${nested ? ' nested' : ''}`} data-command={c.id}>
      <div className="cmd-head">
        <button className="cmd-top" aria-expanded={open} onClick={() => setOpen(!open)} disabled={!more}>
          {nested ? null : (
            <>
              <RunDot state={state} still={still} />
              <b>{commandName(c, item)}</b>
            </>
          )}
          <span className="m">
            {label} · pedido por {by} · hace {short(Date.now() - Date.parse(c.createdAt))}
          </span>
          {more && <span className="n">{more}</span>}
        </button>
        {run >= 0 && (
          <button className="link cmd-tx" onClick={() => showRun(item, run, 'tx')}>
            Ver transcripción →
          </button>
        )}
      </div>
      {typeof c.args.text === 'string' && c.args.text && (open || going || first) && <div className="cmd-ask m">«{c.args.text}»</div>}
      {said.map((m, i) => (
        <Said key={i} text={m.text} repo={repo} clip={open ? undefined : clip} cut={cut} />
      ))}
      {!c.messages.length && going && <div className="cmd-say m">{c.status === 'queued' ? 'Esperando a que el runner lo tome…' : 'Arrancando…'}</div>}
    </div>
  );
}

// One answer, its leading emoji as an icon; closed, only its first lines.
function Said({ text, repo, clip, cut }: { text: string; repo: string; clip?: RefObject<HTMLDivElement | null>; cut?: boolean }) {
  const markdown = useMarkdown();
  const lead = leadIcon(text);
  return (
    <div className={`cmd-say${clip ? ' clip' : ''}${clip && cut ? ' cut' : ''}`}>
      {lead.icon}
      <div ref={clip} className="md" dangerouslySetInnerHTML={{ __html: markdown.html(lead.text, repo) }} />
    </div>
  );
}
