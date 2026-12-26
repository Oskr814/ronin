import { useState, type ReactNode } from 'react';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { showRun, showRuns } from '@apps/dashboard/src/shell/hooks.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Since } from '@apps/dashboard/src/lib/runs.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Avatar } from './model.js';

// A tab's conversation as a timeline: each entry a node on a rail, its line
// (who did what, when, and how it's going) and, under it, what there is to
// read in one box, the same for all of them: what a person wrote, a review,
// a review thread, what was asked of ronin and its answer. One tone; only
// what needs someone (it failed, changes were asked) takes a color.

export function Event({
  node,
  line,
  children,
  className = '',
  ...rest
}: {
  node: ReactNode;
  line: ReactNode;
  children?: ReactNode;
  className?: string;
  'data-command'?: string;
}) {
  return (
    <article className={`ev ${className}`.trim()} {...rest}>
      <div className="ev-node" aria-hidden="true">
        {node}
      </div>
      <div className="ev-main">
        <div className="ev-line">{line}</div>
        {children}
      </div>
    </article>
  );
}

// A person's node: their avatar.
export const PersonNode = ({ login }: { login: string }) => <Avatar login={login} />;

// When, as a link to it on GitHub when it has one.
export const When = ({ at, url }: { at: string; url?: string }) =>
  url ? (
    <a className="ev-when" href={url} target="_blank" rel="noopener">
      {when(at)}
    </a>
  ) : (
    <span className="ev-when">{when(at)}</span>
  );

const ICONS: Record<string, string> = {
  preview: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  adjust: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  conflicts: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4"/>',
  merge: '<path d="M5 12l5 5L20 7"/>',
  answer: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>',
  unblock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  look: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  thread: '<path d="m8 9-3 3 3 3M16 9l3 3-3 3M13 7l-2 10"/>',
  other: '<path d="M13 3 4 14h7l-1 7 9-11h-7Z"/>',
};
const ICON_OF: Record<string, string> = {
  preview: 'preview',
  'preview-data': 'preview',
  'preview-stop': 'preview',
  'preview-update': 'preview',
  'preview-vars': 'preview',
  adjust: 'adjust',
  'resolve-conflicts': 'conflicts',
  'auto-merge-on': 'merge',
  'auto-merge-off': 'merge',
  answer: 'answer',
  'issue-answers': 'answer',
  unblock: 'unblock',
  spike: 'look',
  explore: 'look',
  'internal-review': 'look',
};
export const Icon = ({ name, tone = '' }: { name: string; tone?: string }) => (
  <span className={`ev-icon ${tone}`.trim()}>
    <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: ICONS[name] ?? ICONS.other! }} />
  </span>
);

// What was asked, as the end of «ana-dev pidió …».
const app = (c: ItemCommand) => (typeof c.args.app === 'string' ? ` de ${c.args.app}` : '');
const ASKED: Record<string, (c: ItemCommand) => string> = {
  preview: (c) => `la preview${app(c)}`,
  'preview-data': () => 'ajustar los datos de la preview',
  'preview-stop': () => 'bajar la preview',
  'preview-update': () => 'la preview al último commit',
  'preview-vars': () => 'reiniciar la preview con otras variables',
  adjust: () => 'un ajuste',
  'resolve-conflicts': () => 'resolver los conflictos',
  'auto-merge-on': () => 'el auto-merge',
  'auto-merge-off': () => 'sacar el auto-merge',
  unblock: () => 'destrabarlo',
  spike: (c) => `un spike${typeof c.args.app === 'string' ? ` en ${c.args.app}` : ''}`,
  prototype: (c) => `un prototipo${app(c)}`,
  spec: (c) => `un spec${app(c)}`,
  explore: (c) => `una exploración${app(c)}`,
  answer: () => 'responder sus preguntas',
  'issue-answers': () => 'responder sus preguntas',
  'internal-review': () => 'la review interna',
  'retry-writes': () => 'reintentar las escrituras',
  'discard-writes': () => 'descartar las escrituras',
};
const STATE: Record<string, [string, string]> = {
  queued: ['', 'en cola'],
  running: ['', 'trabajando'],
  done: ['', 'listo'],
  failed: ['crit', 'no se pudo'],
};

// What was asked of ronin (#659): who asked what, how it's going, what they
// wrote and ronin's last answer (all of them, opened); its transcript, or
// its run live while it goes. `run`: which of the item's
// runs its link opens (commandRun). `repeats`: how many times it was asked, when more than once
// (Corridas has them all). Its run spins in the item's head (#519): here, a
// word and a clock.
export function RequestEvent({
  c,
  repo,
  item,
  run,
  repeats,
}: {
  c: ItemCommand;
  repo: string;
  item: string;
  run: { index: number; live: boolean };
  repeats?: string;
}) {
  const [open, setOpen] = useState(false);
  const [tone, label] = STATE[c.status] ?? STATE.failed!;
  const going = c.status === 'queued' || c.status === 'running';
  const pushed = c.requestedBy === 'ronin' || c.kind === 'preview-update';
  const asked = typeof c.args.text === 'string' ? c.args.text.trim() : '';
  const said = open ? c.messages : c.messages.slice(-1);
  const error = c.status === 'failed' && !c.messages.length ? c.error : null;
  const links = [
    run.index >= 0 && (
      <button key="tx" type="button" onClick={() => showRun(item, run.index, 'tx')}>
        {run.live ? 'Ver en vivo' : 'Transcripción'}
      </button>
    ),
    c.messages.length > 1 && (
      <button key="more" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Ver menos' : `Ver las ${c.messages.length} respuestas`}
      </button>
    ),
    repeats && (
      <span key="again" className="ev-again">
        {repeats} ·{' '}
        <button type="button" onClick={() => showRuns(item)}>
          Corridas
        </button>
      </span>
    ),
  ].filter(Boolean);
  const box = asked || said.length || error || links.length;
  return (
    <Event
      className={`request ${c.status}`}
      data-command={c.id}
      node={<Icon name={ICON_OF[c.kind] ?? 'other'} tone={tone} />}
      line={
        <>
          {pushed ? (
            <>
              <b>ronin</b> actualizó <span className="ev-what">la preview</span> por un push
            </>
          ) : (
            <>
              <b>{c.requestedBy}</b> pidió <span className="ev-what">{(ASKED[c.kind] ?? (() => c.kind))(c)}</span>
            </>
          )}
          <When at={c.createdAt} />
          <span className={`ev-state ${tone}`.trim()}>
            {label}
            {c.status === 'running' && c.startedAt ? (
              <>
                {' '}
                <Since at={c.startedAt} className="ev-clock" />
              </>
            ) : null}
          </span>
        </>
      }
    >
      {box ? (
        <div className={`ev-box${c.status === 'failed' ? ' fail' : ''}${going && !said.length ? ' asked' : ''}`}>
          {asked && <p className="ev-ask">«{asked}»</p>}
          {said.map((m, i) => (
            <Md key={i} text={m.text} repo={repo} />
          ))}
          {error && <p>{error}</p>}
          {links.length ? <div className="ev-links">{links}</div> : null}
        </div>
      ) : null}
    </Event>
  );
}
