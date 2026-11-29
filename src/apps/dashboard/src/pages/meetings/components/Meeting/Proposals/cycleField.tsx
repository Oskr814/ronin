import type { ReactNode } from 'react';
import { CYCLE } from '@apps/dashboard/src/pages/meetings/model.js';
import { changing, cycleName, type Ctx } from './ctx.js';
import { LinIcon } from './LinIcon.js';
import { Select } from './Select.js';

// The cycle a proposal goes to in Linear: shown, or chosen while reviewing.
export function cycleField(
  c: Ctx,
  id: string,
  value: string | undefined,
  label: ReactNode = (
    <>
      <LinIcon /> Ciclo
    </>
  ),
): ReactNode {
  const planning = c.planning;
  if (!planning) return null;
  if (!changing(c, id))
    return value ? (
      <span key="cycle">
        <LinIcon /> {CYCLE[value] ?? value}
      </span>
    ) : null;
  // The current cycle and the next, by what the page knows of Linear.
  const current = planning.cycles.find((x) => x.current);
  const next = planning.cycles.find((x) => !x.current && (!current || x.startsAt >= current.endsAt));
  return (
    <Select
      key="cycle"
      c={c}
      field="cycle"
      id={id}
      value={value}
      label={label}
      options={[
        ['', 'sin ciclo'],
        ['current', current ? `${cycleName(current)} (el actual)` : 'El ciclo actual'],
        ['next', next ? `${cycleName(next)} (el próximo)` : 'El próximo ciclo'],
      ]}
    />
  );
}
