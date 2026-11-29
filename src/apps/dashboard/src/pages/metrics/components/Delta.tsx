// The change against the previous period, green when it's for the better.
export function Delta({ cur, prev, upIsGood, fmt = String }: { cur: number | null; prev: number | null; upIsGood: boolean; fmt?: (v: number) => string }) {
  if (cur === null || prev === null || cur === undefined || prev === undefined || prev === 0) return <span className="eq">sin comparación</span>;
  const ch = (cur - prev) / prev;
  if (Math.abs(ch) < 0.03)
    return (
      <>
        <span className="eq">igual</span> que antes ({fmt(prev)})
      </>
    );
  return (
    <>
      <span className={ch > 0 === upIsGood ? 'up' : 'down'}>
        {ch > 0 ? '▲' : '▼'} {Math.round(Math.abs(ch) * 100)}%
      </span>{' '}
      vs. {fmt(prev)}
    </>
  );
}
