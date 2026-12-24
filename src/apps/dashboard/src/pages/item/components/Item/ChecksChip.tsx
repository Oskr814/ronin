import { type SnapshotItem, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { CheckName } from '@apps/dashboard/src/lib/CheckName.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { checksChip } from '@apps/dashboard/src/pages/item/model.js';
import { ChipMenu } from './ChipMenu.js';
import { CHECK_STATE } from './model.js';

// The checks of the item's PR, in one chip, with each one in its dropdown.
// `prefix`: the PR's number, on an issue's page.
export function ChecksChip({ item, prefix = '' }: { item: SnapshotItem; prefix?: string }) {
  const w = useWords()(item.repo);
  const chip = checksChip(item.pr?.checks);
  if (!chip) return null;

  return (
    <ChipMenu cls={chip[0]} label={prefix + chip[1]} name={`Checks de ${w.change.ref(item.pr!.number)}`}>
      <ul className="checks">
        {item.pr!.checks.map((check, i) => (
          <li key={i}>
            <Dot cls={CHECK_STATE[check.outcome][0]} />
            <CheckName check={check} />
            <span className="m">{CHECK_STATE[check.outcome][1]}</span>
          </li>
        ))}
      </ul>
    </ChipMenu>
  );
}
