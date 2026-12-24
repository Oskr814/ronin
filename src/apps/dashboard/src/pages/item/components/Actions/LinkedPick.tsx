import type { Action } from '@apps/dashboard/src/pages/item/model.js';

type Pr = NonNullable<Action['linked']>[number];

// Which of the issue's changes linked by hand Reemplazar or Desvincular is
// about (#956), with the options of Nuevo issue. With only one, it's said,
// not asked.
export function LinkedPick({
  linked,
  legend,
  value,
  onPick,
  refOf,
}: {
  linked: Pr[];
  legend: string;
  value: number | null;
  onPick: (pr: number) => void;
  refOf: (n: number) => string;
}) {
  if (linked.length === 1)
    return (
      <p className="help">
        {legend}: <b>{refOf(linked[0].number)}</b> {linked[0].title}
      </p>
    );

  return (
    <fieldset className="ni-after" id="dlg-linked">
      <legend>{legend}</legend>
      {linked.map((p) => (
        <label key={p.number} className="check">
          <input type="radio" name="dlg-linked" value={p.number} checked={value === p.number} onChange={() => onPick(p.number)} />
          <span>
            {refOf(p.number)} {p.title}
            {p.branch ? (
              <small>
                {p.branch} · {p.author}
                {p.draft ? ' · borrador' : ''}
              </small>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
