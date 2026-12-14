import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import type { ApproveOutcome } from '@domains/meetings/approve.js';
import { refresh, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { ICON } from '@apps/dashboard/src/lib/icons.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { approveItems, created, editable, newForm, type Detail, type Form } from '@apps/dashboard/src/pages/meetings/model.js';
import { ApproveBar } from './Proposals/ApproveBar.js';
import { Check } from './Proposals/Check.js';
import { isOff, type Cites, type Ctx } from './Proposals/ctx.js';
import { cycleField } from './Proposals/cycleField.js';
import { FromNotes } from './Proposals/FromNotes.js';
import { IssueCard } from './Proposals/IssueCard.js';
import { LinIcon } from './Proposals/LinIcon.js';
import { Meta } from './Proposals/Meta.js';
import { Result } from './Proposals/Result.js';
import { Section } from './Proposals/Section.js';
import { Select } from './Proposals/Select.js';
import { Text } from './Proposals/Text.js';
import { Title } from './Proposals/Title.js';

// What ronin proposes out of a meeting, and its review (#62, entrega 3): the
// person marks what goes, changes titles, descriptions and where each one
// goes in Linear, and creates it at their name, or sets the rest aside.

export type { Cites };

export function Proposals({ d, cites, onDone }: { d: Detail; cites: Cites; onDone: () => Promise<unknown> }) {
  const shell = useShell();
  const session = useSession();
  const [form, setForm] = useViewState<Form | null>(`meeting-form:${d.number}:${d.proposals?.at ?? ''}`, null);
  const [approving, setApproving] = useState(false);
  const p = d.proposals;
  if (!p) return <p className="note">Todavía no hay propuestas: ronin no terminó de leer las notas.</p>;
  const f = form ?? newForm(d);
  const planning = session.planning(d.repo);
  const c: Ctx = {
    d,
    f,
    cites,
    planning,
    setOn(id, on) {
      const next = { ...f.on, [id]: on };
      // A project's issues go with it.
      const project = p.projects.find((x) => x.id === id);
      if (project) for (const i of project.issues) if (!created(d, i.id)) next[i.id] = on;
      setForm({ ...f, on: next });
    },
    setField(field, id, value) {
      setForm({ ...f, [field]: { ...f[field], [id]: value } });
    },
  };
  const anyCreated = Object.values(d.results).some((r) => r.ok);

  const approve = async () => {
    if (approving) return;
    const items = approveItems(d, f);
    setApproving(true);
    try {
      // onlyJson, an untyped middleware, hides the route's answer from the client.
      const out = (await ok(client.api.meetings[':n'].approve.$post({ param: { n: String(d.number) }, json: { items } }))) as ApproveOutcome;
      shell.toast(
        out.failed ? `Se crearon ${out.created}; ${out.failed} no se pudieron crear: puedes intentarlo de nuevo.` : `Listo: se crearon ${out.created}.`,
      );
      void refresh();
    } catch (e) {
      setApproving(false);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo: ${(e as Error).message}`);
    }
    setApproving(false);
    setForm(null);
    await onDone();
  };
  const discard = async () => {
    if (!confirm('¿Descartar lo que queda de esta reunión? No se crea nada más.')) return;
    try {
      await ok(client.api.meetings[':n'].discard.$post({ param: { n: String(d.number) } }));
      shell.toast('Listo: la reunión quedó descartada.');
      void refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo: ${(e as Error).message}`);
    }
    await onDone();
  };

  const projects = p.projects.map((x) => (
    <div key={x.id} className={`reu-pr proj ${isOff(c, x.id) ? 'off' : ''}`}>
      <div className="reu-h">
        <Check c={c} id={x.id} label="Incluir este proyecto" />
        <span className="reu-kind proj">
          <LinIcon /> proyecto nuevo
        </span>
        <Title c={c} id={x.id} value={x.name} label="Nombre del proyecto" />
      </div>
      {x.why && <div className="reu-why">{x.why}</div>}
      <Meta
        parts={[
          <span key="state">Linear · estado Backlog</span>,
          editable(d) && planning && !created(d, x.id) ? (
            <Select
              key="lead"
              c={c}
              field="lead"
              id={x.id}
              value={x.lead ?? ''}
              label="Líder"
              options={[['', 'sin líder'], ...planning.people.map((u): [string, string] => [u.name, u.name])]}
            />
          ) : x.lead ? (
            <span key="lead">líder {x.lead}</span>
          ) : null,
        ]}
      />
      <div className="reu-xs">
        <FromNotes c={c} k={`q-${x.id}`} cites={x.cites} />
        {x.description && <Text c={c} k={`b-${x.id}`} id={x.id} label="Descripción" body={x.description} />}
      </div>
      <Result c={c} id={x.id} />
      <div className="reu-kids">
        <div className="reu-kids-h">Sus issues · en GitHub, dentro de este proyecto</div>
        {x.issues.map((i) => (
          <IssueCard key={i.id} c={c} i={i} kid />
        ))}
      </div>
    </div>
  ));
  const comments = p.comments.map((x) => (
    <div key={x.id} className={`reu-pr ${isOff(c, x.id) ? 'off' : ''}`}>
      <div className="reu-h">
        <Check c={c} id={x.id} label="Incluir este comentario" />
        <span className="reu-kind com">comentario</span>
        <b>
          en{' '}
          {typeof x.issue === 'number' ? (
            <button className="link" onClick={() => shell.openItem(`${d.repo}#${x.issue}`)}>
              #{x.issue}
            </button>
          ) : (
            x.issue
          )}{' '}
          <span className="reu-it">{x.issueTitle}</span>
        </b>
      </div>
      {x.why && <div className="reu-why">{x.why}</div>}
      <Meta
        parts={[
          cycleField(
            c,
            x.id,
            x.cycle,
            <>
              <LinIcon /> Pasarlo a
            </>,
          ),
        ]}
      />
      <div className="reu-xs">
        <FromNotes c={c} k={`q-${x.id}`} cites={x.cites} />
        <Text c={c} k={`b-${x.id}`} id={x.id} label="Comentario" body={x.body} />
      </div>
      <Result c={c} id={x.id} />
    </div>
  ));
  const discarded = p.discarded.map((x, i) => (
    <div key={i} className="reu-disc">
      <b>{x.topic}</b>
      <span className="reu-why">{x.why}</span>
      <div className="reu-xs">
        <FromNotes c={c} k={`d-${i}`} cites={x.cites} />
      </div>
    </div>
  ));
  return (
    <>
      {d.status === 'done' && (
        <div className="pd-now">
          <div className="k">{ICON.ok} Creado</div>
          <div className="t">Se creó todo lo aprobado</div>
          <div className="d">Lo que no se marcó quedó fuera. Los issues se crearon sin asignar: el equipo decide quién los toma.</div>
        </div>
      )}
      {d.status === 'discarded' && (
        <div className="pd-now">
          <div className="k">{ICON.ok} Descartada</div>
          <div className="t">{anyCreated ? 'Lo que faltaba quedó fuera' : 'No se creó nada de esta reunión'}</div>
        </div>
      )}
      {p.summary && <p className="reu-summary">{p.summary}</p>}
      <Section title="Proyectos" n={p.projects.length} hint="en Linear: GitHub no tiene proyectos">
        {projects}
      </Section>
      <Section title="Issues" n={p.issues.length}>
        {p.issues.map((i) => (
          <IssueCard key={i.id} c={c} i={i} />
        ))}
      </Section>
      <Section title="En issues que ya existen" n={p.comments.length}>
        {comments}
      </Section>
      <Section title="Descartado" n={p.discarded.length} hint="lo que se habló y no pide trabajo nuevo">
        <div className="reu-discs">{discarded}</div>
      </Section>
      {editable(d) && <ApproveBar d={d} f={f} busy={approving} anyCreated={anyCreated} onApprove={() => void approve()} onDiscard={() => void discard()} />}
    </>
  );
}
