import type { Message } from '@apps/dashboard/src/pages/requests/model.js';

// The interview of a big request (#225), in a message: the questions ronin
// left, the person's answers, ronin's summary, or how the person sent it on.
const KIND: Record<string, string> = { one: 'una opción', many: 'varias', text: 'texto' };
function QA({ rows }: { rows: Array<[string, string, string?]> }) {
  return (
    <dl className="pd-qa">
      {rows.map(([k, v, cls], i) => (
        <div key={i}>
          <dt>{k}</dt>
          <dd className={cls ?? ''}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
export function Interview({ m }: { m: Message }) {
  if (m.questions) {
    return (
      <ol className="pd-qs">
        {m.questions.map((q) => (
          <li key={q.id}>
            {q.text}{' '}
            <span className="m">
              {KIND[q.kind] ?? ''}
              {q.optional ? ', opcional' : ''}
            </span>
            {q.options && (
              <span className="o">
                {q.options.join(' · ')}
                {q.other ? ' · Otra' : ''}
              </span>
            )}
          </li>
        ))}
      </ol>
    );
  }
  if (m.answers) return <QA rows={m.answers.map((a) => [a.question, a.answer, a.unsure ? 'unsure' : ''])} />;
  if (m.understood) {
    const u = m.understood;
    return (
      <QA
        rows={[
          ...u.decisions.map((x): [string, string] => [x.topic, x.decision]),
          ...(u.team.length ? [['Lo decide el equipo', u.team.join(' · '), 'unsure'] as [string, string, string]] : []),
          ...(u.out.length ? [['Queda fuera', u.out.join(' · ')] as [string, string]] : []),
        ]}
      />
    );
  }
  if (m.confirmed) return <p className="m">Confirmó el resumen.</p>;
  if (m.skipped) return <p className="m">Lo envió al equipo sin responder.</p>;
  return null;
}
