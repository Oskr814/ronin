import { when } from '@apps/dashboard/src/lib/format.js';
import { firstName, type Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { Interview } from './Interview.js';
import { PrototypeLink } from './PrototypeLink.js';
import { Patch } from './Patch.js';

const Block = ({ title, text }: { title: string; text?: string | null }) =>
  text ? (
    <>
      <h4>{title}</h4>
      <p>{text}</p>
    </>
  ) : null;

export function Team({ d }: { d: Detail }) {
  const v = d.verdict;
  if (!v) return <p className="note">Todavía sin clasificar.</p>;
  // What the person decided in the interview (#225): the last summary, or their answers.
  const summary = d.messages.filter((m) => m.understood).at(-1);
  const answers = d.messages.filter((m) => m.answers);
  return (
    <div className="pd-doc">
      {v.kind === 'big' ? (
        <Block title="Por qué es para el equipo" text={v.reason} />
      ) : (
        <Block title="Qué cambia, en palabras de la persona" text={v.proposal} />
      )}
      {summary ? (
        <>
          <h4>
            Lo que definió {firstName(d.person)}
            {d.interview?.confirmed ? '' : ' (sin confirmar)'}
          </h4>
          <Interview m={summary} />
        </>
      ) : answers.length ? (
        <>
          <h4>Lo que respondió {firstName(d.person)}</h4>
          {answers.map((m) => (
            <Interview key={m.id} m={m} />
          ))}
        </>
      ) : null}
      <Block title="Cómo reproducirlo" text={d.bug?.steps} />
      <Block title="Resumen técnico" text={v.summary} />
      <Block title="Lo que se le pidió al prototipo" text={v.instruction} />
      {d.prototypes.map((p) => [
        <h4 key={`h${p.round}`}>
          Prototipo {p.round} · {when(p.at)}
        </h4>,
        <p key={`p${p.round}`}>{p.summary}</p>,
        p.html ? (
          <PrototypeLink key={`d${p.round}`} n={d.number} round={p.round} />
        ) : p.patch ? (
          <Patch key={`d${p.round}`} n={d.number} of="prototype" round={p.round} />
        ) : (
          <p key={`d${p.round}`} className="m">
            Sin diff: el después es una maqueta.
          </p>
        ),
      ])}
    </div>
  );
}
