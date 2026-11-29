import { useRepoColor, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { FollowButton, requestFollowId } from '@apps/dashboard/src/lib/follows.js';
import { ago, useNow } from '@ui/time.js';
import { BugTag, PriorityTag, repoShort, StatusChip, Stepper, type Detail } from '@apps/dashboard/src/pages/requests/model.js';

// The request's head: where it is, its title, its state, who asked, its
// issue and PR, and its steps.
export function Head({ d }: { d: Detail }) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const w = useWords()(d.repo);
  const now = useNow();

  return (
    <div className="head pd-head">
      <div className="crumb">
        <button className="link" onClick={() => shell.openRequests()}>
          Portal de pedidos
        </button>{' '}
        / <i style={{ background: repoColor(d.repo) }} />
        {repoShort(d.repo)} · {d.appName}
        <FollowButton entry={{ item: requestFollowId(d.number), kind: 'request', repo: d.repo, title: d.title }} />
      </div>
      <div className="row">
        <h1>
          {d.title} <span className="n">P-{d.number}</span>
        </h1>
      </div>
      <div className="state">
        <StatusChip p={d} />
        <PriorityTag p={d} />
        <BugTag p={d} />
        {d.deployed && (
          <span className="chip ok" title={when(d.deployed.at)}>
            en la aplicación desde {d.deployed.tag}
          </span>
        )}
        <span>{d.person}</span>
        <span className="m">abierto {ago(d.createdAt, now)}</span>
        {d.issue && (
          <button className="link" onClick={() => shell.openItem(`${d.repo}#${d.issue!.number}`)}>
            #{d.issue.number}
          </button>
        )}
        {d.work &&
          (d.workItem ? (
            <button className="link" onClick={() => shell.openItem(d.workItem!)}>
              {d.work.key}
            </button>
          ) : (
            <a className="link" href={d.work.url} target="_blank" rel="noopener">
              {d.work.key}
            </a>
          ))}
        {d.pr && (
          <button className="link" onClick={() => shell.openItem(`${d.repo}#${d.pr}`)}>
            {capital(w.change.one)} {w.change.ref(d.pr)}
          </button>
        )}
      </div>
      <Stepper p={d} />
    </div>
  );
}
