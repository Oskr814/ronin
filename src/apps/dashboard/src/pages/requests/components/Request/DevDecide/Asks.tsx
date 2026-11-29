import type { Decision } from './useDecision.js';
import { Row } from './Row.js';

// «Antes de aprobar» (#413): what to decide before approving, each with
// the dev's answer, for whoever can act.
export function Asks({ asks, canAct, dec }: { asks: string[]; canAct: boolean; dec: Decision }) {
  const { answers, setAnswers, sending } = dec;

  return (
    <Row label="Antes de aprobar">
      <ul className="pd-dc-ask">
        {asks.map((x, i) => (
          <li key={i}>
            {x}
            {canAct && (
              <textarea
                className="pd-dc-ans"
                rows={1}
                maxLength={2000}
                aria-label={`Tu respuesta: ${x}`}
                placeholder="Tu respuesta (opcional): ronin la sigue al hacerlo"
                value={answers[i] ?? ''}
                disabled={sending}
                onChange={(e) => {
                  const next = [...answers];
                  next[i] = e.target.value;
                  setAnswers(next);
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Row>
  );
}
