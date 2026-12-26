import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { CodexAccountSec } from './Codex/Account.js';
import { AccountLevels } from '../Models/AccountLevels.js';
import { useModelsPage } from '@apps/dashboard/src/pages/settings/WorkspaceModels.js';
import { CodexUsage } from './Codex/Usage.js';
import { CodexGateways } from './Codex/Gateways.js';
import { DefaultAgent } from './DefaultAgent.js';
import { LevelsTip } from './LevelsTip.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { Missing } from './Missing.js';
import { Program } from './Program.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { usePrograms } from '@apps/dashboard/src/lib/programs/query.js';

// The workspace's Codex (#1019): the account that runs its tasks, signed in
// from here (`codex login --device-auth`, in its folder) or one the
// installation already has; whether it's the workspace's default agent; and
// the model of each of ronin's levels, of the ones the account has (#1137); and its plan and
// its windows.
export function Codex({ data, slug }: { d: Page; data: Data; slug: string }) {
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  const x = data.codex;
  const page = useModelsPage(slug);
  // Its program (#1381): nothing connects before it's installed.
  const program = usePrograms().of('codex');
  if (!w || !x) return <div className="empty">Leyendo…</div>;

  // Its account with a login; a gateway (#1302) is another connection, below.
  const agent = w.agents.find((a) => a.integration === 'codex' && a.kind !== 'gateway');
  const gateways = w.agents.some((a) => a.integration === 'codex' && a.kind === 'gateway');
  const mine = agent ? x.accounts.find((a) => a.account === agent.account) : undefined;
  const locked = program && program.step !== 'installed' && !mine && !gateways;
  const repos = (data.workspaces?.workspaces ?? []).filter((y) => mine?.workspaces.includes(y.slug)).flatMap((y) => y.repos);
  // Its levels (#1137): this account's, as Agente y modelos shows them.
  const levels = page.data?.agents?.find((a) => a.integration === 'codex' && a.account === mine?.account)?.levels;

  return (
    <>
      <p className="lead">
        Las conexiones de Codex de {w.name}: una cuenta, con la sesión de ChatGPT que la paga (es de la instalación, y otro workspace puede usar la misma), y
        los gateways compatibles con la API de OpenAI.
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <Program kind="codex" />
      {locked ? (
        <Sec title="Cuenta">
          <Row label="Sin conexión" desc={`Se conecta después de instalar ${program.name}.`} ctl={null} />
        </Sec>
      ) : (
        <>
          {!gateways && (!mine?.signedIn || mine.lostAt) && (!program || program.step === 'installed') ? (
            <TourTip step="agent" title="Conecta Codex">
              Con tu cuenta de ChatGPT, o con el gateway del equipo.
            </TourTip>
          ) : null}
          <CodexAccountSec key={mine?.account ?? ''} w={w} mine={mine} accounts={x.accounts} />
          <CodexGateways w={w} />
        </>
      )}
      {mine || gateways ? <DefaultAgent data={data} slug={slug} /> : null}
      {mine?.signedIn && !mine.lostAt && levels && !gateways ? <LevelsTip /> : null}
      {mine && levels ? <AccountLevels integration="codex" account={mine.account} levels={levels} onSaved={() => page.refetch()} /> : null}
      {mine ? <CodexUsage a={mine} repos={repos} /> : null}
    </>
  );
}
