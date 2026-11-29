export function MiniBars({ values, color }: { values: number[]; color: string }) {
  const W = 220,
    H = 46,
    max = Math.max(...values, 1),
    cw = W / values.length;
  return (
    <svg className="mt-mini" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {values.map((v, i) => (
        <rect
          key={i}
          x={i * cw + 2}
          y={H - 2 - ((H - 6) * v) / max}
          width={cw - 4}
          height={Math.max(1, ((H - 6) * v) / max)}
          rx="2"
          fill={color}
          opacity=".85"
        />
      ))}
    </svg>
  );
}
