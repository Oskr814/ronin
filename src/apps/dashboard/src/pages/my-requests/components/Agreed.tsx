// What was agreed, a line each: its topic and what was decided.
export function Agreed({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="mr-said">
      {rows.map(([topic, decision], i) => (
        <div key={i}>
          <dt>{topic}</dt>
          <dd>{decision}</dd>
        </div>
      ))}
    </dl>
  );
}
