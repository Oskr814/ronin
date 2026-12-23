import type { ReactNode } from 'react';
import type { FindingConfidence, FindingSeverity } from '@domains/review/types.js';
import { KIND_NAME, type Finding } from './model.js';

// What a finding's card says: its title, what it is, how grave and how sure,
// where, the explanation and what the review suggests. One from before the
// review kept them has only its kind and its explanation.

const SEVERITY: Record<FindingSeverity, string> = { critical: 'Severidad alta', important: 'Severidad moderada', minor: 'Severidad baja' };
const CONFIDENCE: Record<FindingConfidence, string> = { high: 'Confianza alta', medium: 'Confianza media' };

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Its words, with `code` as code.
const inline = (text: string): ReactNode[] => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

// Cut from its start if it doesn't fit: the file's name is what's read.
export function CardPlace({ finding }: { finding: Finding }) {
  const place = `${finding.path}:${finding.lineFrom}`;

  return (
    <div className="fxp-loc" title={place}>
      <bdi>{place}</bdi>
    </div>
  );
}

// `place`: false when the card says where in its header, as on a phone.
export function CardBody({ finding, place }: { finding: Finding; place: boolean }) {
  return (
    <div className="fxp-body">
      <h2>{inline(finding.title)}</h2>
      <div className="fxp-chips">
        <span className="chip fxchip">{capital(KIND_NAME[finding.kind])}</span>
        {finding.severity && <span className="chip">{SEVERITY[finding.severity]}</span>}
        {finding.confidence && <span className="chip">{CONFIDENCE[finding.confidence]}</span>}
      </div>
      {place && <CardPlace finding={finding} />}
      <section className="fxp-text">
        <h3>Explicación</h3>
        <p>{inline(finding.text)}</p>
      </section>
      <CardState finding={finding} />
      {(finding.fix || finding.fixCode) && (
        <section className="fxp-fix">
          <h3>Sugerencia</h3>
          {finding.fix && <p>{inline(finding.fix)}</p>}
          {finding.fixCode && <pre>{finding.fixCode}</pre>}
        </section>
      )}
    </div>
  );
}

function CardState({ finding }: { finding: Finding }) {
  if (finding.status === 'stale') {
    return (
      <div className="fxp-note stale">
        Desactualizado: la línea cambió en <span className="mono">{finding.seenSha.slice(0, 7)}</span>.
      </div>
    );
  }

  if (finding.status === 'resolved') return <div className="fxp-note ok">{finding.resolvedBy ? `Resuelto por ${finding.resolvedBy}.` : 'Resuelto.'}</div>;

  if (finding.status === 'fixed') {
    return (
      <div className="fxp-note ok">
        Resuelto por <span className="mono">{(finding.fixedSha ?? finding.seenSha).slice(0, 7)}</span>.
      </div>
    );
  }

  return null;
}
