import type { ReactNode } from 'react';
import { useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ago, useNow } from '@ui/time.js';
import { pairsOf } from '@ui/components/Compare.js';
import { imagePath, type Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { Pairs } from '../Pairs.js';
import { PrototypeLink } from './PrototypeLink.js';
import { Asks } from './DevDecide/Asks.js';
import { Choices } from './DevDecide/Choices.js';
import { Confirm } from './DevDecide/Confirm.js';
import { Details } from './DevDecide/Details.js';
import { facts } from './DevDecide/model.js';
import { Row } from './DevDecide/Row.js';
import { Summary } from './DevDecide/Summary.js';
import { useDecision } from './DevDecide/useDecision.js';

// A request that waits for a dev before ronin makes it (#353): a prototype
// the person approved, or a reported error's small fix (#137). Its Ahora
// (#406) shows only what the decision needs — what changes with its
// before and after, what to decide before approving, and one line of scope
// and tests — with the rest folded under Detalles, and the three
// decisions: deploy it (ronin approves its PR as whoever decides and it
// merges on green CI), make it with a review of the PR, or not do it, with
// a reason the person gets. Approving it, the dev may answer each point of
// «Antes de aprobar» (#413) and, confirming it, add a note: both go in its
// issue, and ronin follows them.
// A big one already in the team's issue, without its PR, is decided here
// too (#772): its spec is asked for — a conversation with ronin in that
// issue, which ends when its pull request is merged —, its issue is
// delegated as it is (#1467), or it closes with the reason. How big it is
// is seen first in the chat beside it. While its spec goes on, this says so and opens the issue.

// `opens`: a button to open its issue, for a big one; `item`, that issue's
// item in the tablero, where its spec is talked over.
export function DevDecide({ d, opens, item }: { d: Detail; opens?: ReactNode; item?: string | null }) {
  const session = useSession();
  const w = useWords()(d.repo);
  const now = useNow();
  const f = facts(d);
  const dec = useDecision(d, item, f);
  const { who, big, issue, repro, shown, since, asks } = f;
  const { open, talking, error } = dec;
  const pairs = shown ? pairsOf(shown, (file) => imagePath(d.number, file)) : null;
  const page = d.bug || d.worded ? undefined : d.prototypes.filter((p) => p.html).at(-1);
  const canAct = session.can(d.repo, 'acciones');
  const canDeploy = canAct && session.can(d.repo, 'desplegar');

  return (
    <div className="pd-now pd-dc">
      <div className="k">{talking ? 'Ahora · con el equipo' : canAct ? 'Ahora · te toca decidir' : 'Ahora · espera la decisión de un dev'}</div>
      <div className="t">
        {talking ? `El spec se conversa en ${issue}` : big ? '¿Cómo se hace este pedido?' : d.bug ? '¿Se hace este arreglo?' : '¿Se hace este cambio?'}
      </div>
      <div className="meta">
        {talking
          ? `Pedido grande · ${talking.prNumber ? `${w.change.one} ${w.change.ref(talking.prNumber)}, espera que alguien del equipo lo apruebe` : `pidió el spec ${talking.requestedBy} · borrador sin ${w.change.one}`}`
          : big
            ? `Pedido grande · pasó al equipo en el issue ${issue}`
            : d.bug
              ? 'Arreglo chico de un error reportado'
              : `Ajuste chico · ${who} aprobó ${d.worded ? 'la propuesta, sin prototipo' : d.prototypes.length > 1 ? `el ${d.prototypes.length}.º prototipo` : 'el prototipo'}`}
        {since ? ` · espera ${ago(since, now)}` : ''}
      </div>
      {big && canAct && !talking && !open && <div className="d lead">Se puede ver el alcance en el chat antes de elegir.</div>}

      {big ? (
        <Row label="Por qué es grande">{d.verdict?.kind === 'big' && d.verdict.reason ? <p>{d.verdict.reason}</p> : null}</Row>
      ) : (
        <Row label={d.bug ? 'Qué falla' : 'Qué cambia'}>
          {d.bug ? <p>{d.bug.steps || repro?.summary}</p> : d.verdict?.proposal ? <p>{d.verdict.proposal}</p> : null}
          {pairs && <Pairs pairs={pairs} />}
          {page && <PrototypeLink n={d.number} round={page.round} />}
        </Row>
      )}

      {asks.length ? <Asks asks={asks} canAct={canAct} dec={dec} /> : null}

      <Summary d={d} f={f} />

      <Details d={d} f={f} />

      {!canAct ? (
        <p className="m">Lo decide alguien con permiso para las acciones del tablero en este repositorio.</p>
      ) : open ? (
        <Confirm kind={open} d={d} f={f} dec={dec} />
      ) : (
        <Choices big={big} canDeploy={canDeploy} item={item} opens={opens} asks={asks} dec={dec} />
      )}
      {error && <p className="bad">{error}</p>}
    </div>
  );
}
