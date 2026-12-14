import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { CodexAccountSec } from './Codex/Account.js';
import { CodexModels } from './Codex/Models.js';
import { CodexUsage } from './Codex/Usage.js';
import { DefaultAgent } from './DefaultAgent.js';
import { Missing } from './Missing.js';

// The workspace's Codex (#1019): the account that runs its tasks, signed in
// from here (`codex login --device-auth`, in its folder) or one the
// installation already has; whether it's the workspace's default agent; and
// the model of each level, of the ones the account has; and its plan and
// its windows.
export function Codex({ d, data, slug }: { d: Page; data: Data; slug: string }) {
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  const x = data.codex;
  if (!w || !x) return <div className="empty">Leyendo…</div>;

  const agent = w.agents.find((a) => a.integration === 'codex');
  const mine = agent ? x.accounts.find((a) => a.account === agent.account) : undefined;
  const repos = (data.workspaces?.workspaces ?? []).filter((y) => mine?.workspaces.includes(y.slug)).flatMap((y) => y.repos);

  return (
    <>
      <p className="lead">
        La cuenta de Codex que corre las tareas de {w.name}. Se inicia sesión aquí, con la cuenta de ChatGPT que lo paga; la sesión es de la instalación, y otro
        workspace puede usar la misma cuenta.
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <CodexAccountSec key={mine?.account ?? ''} w={w} mine={mine} accounts={x.accounts} />
      {mine ? <DefaultAgent data={data} slug={slug} /> : null}
      {mine ? <CodexModels w={w} account={mine.account} effort={d.agente.effort} /> : null}
      {mine ? <CodexUsage a={mine} repos={repos} /> : null}
    </>
  );
}
