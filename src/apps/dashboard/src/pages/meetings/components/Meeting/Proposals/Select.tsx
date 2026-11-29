import type { ReactNode } from 'react';
import type { Field } from '@apps/dashboard/src/pages/meetings/model.js';
import type { Ctx } from './ctx.js';

export function Select({
  c,
  field,
  id,
  value,
  options,
  label,
}: {
  c: Ctx;
  field: Field;
  id: string;
  value: string | undefined;
  options: Array<[string, string]>;
  label: ReactNode;
}) {
  return (
    <label className="reu-sel">
      {label}{' '}
      <select value={c.f[field][id] ?? value ?? ''} onChange={(e) => c.setField(field, id, e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
