import { onCommit, Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { TrackerPeople as People, WhoTheyAre } from './model.js';

// Who the person is in the tracker of each workspace (#713, #1371): what
// they delegate is assigned to that account there.

interface Props {
  title: string;
  lead: string;
  // «equipo ENG», «proyecto APP».
  scope: string;
  attr: 'linear' | 'jira';
  list: People[];
  mine?: WhoTheyAre;
  onChoose: (key: string, id: string | null) => void;
}

export function TrackerPeople({ title, lead, scope, attr, list, mine, onChoose }: Props) {
  if (!list.length) return null;

  return (
    <Sec title={title} lead={lead}>
      {list.map((t) => {
        // The workspace's, or what was chosen before in one of its repos.
        const chosen = mine?.[t.key] ?? t.repos.map((r) => mine?.[r]).find(Boolean);

        return (
          <Row
            key={t.key}
            label={t.name}
            desc={`${t.workspace ? `${t.workspace} · ` : ''}${scope} ${t.team}`}
            ctl={
              <select
                className="aj-in"
                {...{ [`data-aj${attr}`]: t.key }}
                aria-label={`Tu usuario en ${t.team}`}
                defaultValue={chosen && t.people.some((x) => x.id === chosen.id) ? chosen.id : ''}
                ref={onCommit((el) => onChoose(t.key, el.value || null))}
              >
                <option value="">Sin elegir</option>
                {t.people.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            }
          />
        );
      })}
    </Sec>
  );
}
