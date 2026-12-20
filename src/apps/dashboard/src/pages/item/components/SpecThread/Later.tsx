// The questions left for after these, in the draft's Preguntas abiertas.
export function Later({ n, onLater }: { n: number; onLater: () => void }) {
  if (n <= 0) return null;

  return (
    <p className="later">
      {n === 1 ? 'Una pregunta más' : `${n} preguntas más`} para después de estas ·{' '}
      <button type="button" onClick={onLater}>
        {n === 1 ? 'Verla' : 'Verlas'}
      </button>
    </p>
  );
}
