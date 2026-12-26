import { useQueries, useQuery } from '@tanstack/react-query';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { type ItemView, showRuns } from '@apps/dashboard/src/shell/hooks.js';
import { commandsKey, itemCommands, runQuery } from '@apps/dashboard/src/shell/state.js';
import { hhmm, isMobile } from '@apps/dashboard/src/lib/format.js';
import { duration, Ending, RunDot, Since, Skeleton, Steps } from '@apps/dashboard/src/lib/runs.js';
import { SkillTag } from '@apps/dashboard/src/lib/icons.js';
import { leadIcon } from '@apps/dashboard/src/lib/lead-icon.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { CancelRun } from './CancelRun.js';
import { RunFilesLink } from './RunFilesLink.js';
import { type ListedRun, listedRuns, type Part, partsOf } from './model.js';

// A run's transcript, the same for all of them: what it was and how long,
// what happened, and how it ended. One with several parts (a preview's
// agents, and its app coming up between them) is read whole, each part under
// its bar, so following it live goes from one to the next. Whoever was
// reading further up stays there; whoever was at the bottom of a run still
// going follows it. `tab`: inside the item's Corridas tab.
export function Transcript({ v, tab = false, cancel, pick }: { v: ItemView; tab?: boolean; cancel?: Action; pick?: (action: Action) => void }) {
  const { item } = v;
  const runs = runsOf(v);
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const index = Math.min(v.runIdx, runs.length - 1);
  const run = listedRuns(item, runs, commands ?? []).find((r) => r.entry.idx.includes(index));
  const parts = run ? partsOf(runs, run) : [];
  const agents = parts.flatMap((part) => (part.runId ? [part.runId] : []));
  const reads = useQueries({ queries: agents.map((runId) => runQuery(runId)) });
  const read = (runId: string) => reads[agents.indexOf(runId)]?.data;
  const tx = useRef<HTMLDivElement>(null);
  const shownRun = useRef<string | null>(null);
  const atBottom = useRef(true);
  const loaded = run && agents.every((runId) => read(runId)) ? agents[0]! : null;
  useLayoutEffect(() => {
    const el = tx.current;
    if (!el || !loaded || isMobile()) return;

    if (shownRun.current !== loaded || atBottom.current) el.scrollTop = el.scrollHeight;
    shownRun.current = loaded;
  });
  const back = (
    <button className="link tx-back" onClick={() => showRuns(item.id)}>
      ← Corridas
    </button>
  );
  if (!run)
    return (
      <>
        <div className="tx-head">{back}</div>
        <div className="tx">
          {v.runs === null ? (
            <Skeleton kind="tx" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          )}
        </div>
      </>
    );

  const going = run.state === 'running';
  const alone = parts.length === 1 ? parts[0]! : null;
  const now = parts.findLast((part) => part.runId && part.state === 'running')?.runId;
  const body = (part: Part) => {
    if (part.said)
      return <Steps lines={[{ type: 'text', text: part.said.text }, ...(part.said.error ? [{ type: 'tool_error', text: part.said.error }] : [])]} />;

    const lines = read(part.runId!);

    return lines ? (
      <Steps lines={lines.lines} root={lines.summary.worktree} ended={part.state !== 'running'} />
    ) : (
      <Skeleton kind="tx" label="Cargando la corrida…" />
    );
  };

  return (
    <>
      <div className="tx-head">
        {back}
        <div className="t">
          <RunDot state={run.state} still={tab} />
          <h2>{run.name}</h2>
          {alone?.skill && <SkillTag name={alone.skill} />}
          <span className="m">
            {going ? (
              <Since at={run.startedAt} />
            ) : (
              [hhmm(run.startedAt), run.durationMs !== undefined ? duration(run.durationMs) : null].filter(Boolean).join(' · ')
            )}
          </span>
        </div>
      </div>
      <div
        className="tx"
        id="tx"
        ref={tx}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
        }}
      >
        {alone ? body(alone) : parts.map((part) => <Step key={part.key} part={part} body={body(part)} />)}
        <End run={run} repo={item.repo} />
      </div>
      {now && (
        <div className="tx-foot">
          <CancelRun runId={now} cancel={cancel} pick={pick} />
          <RunFilesLink v={v} runId={now} />
        </div>
      )}
    </>
  );
}

// A part under its bar, which stays at the top while it's read. The run's
// own dot is the one that spins (#519).
function Step({ part, body }: { part: Part; body: ReactNode }) {
  const going = part.state === 'running';

  return (
    <section className={`tx-part${going ? ' on' : ''}`}>
      <header>
        <RunDot state={part.state} still />
        <h3>{part.name}</h3>
        {part.skill && <SkillTag name={part.skill} />}
        <span className="m">{going ? 'en curso' : part.durationMs !== undefined ? duration(part.durationMs) : ''}</span>
      </header>
      <div className="b">{body}</div>
    </section>
  );
}

// How it ended. A preview that didn't come up says why as it was answered,
// with the end of its log.
function End({ run, repo }: { run: ListedRun; repo: string }) {
  if (run.command?.status !== 'failed' || !run.error) return <Ending summary={run} />;

  return (
    <div className="end crit">
      <Md text={leadIcon(run.error).text} repo={repo} />
    </div>
  );
}
