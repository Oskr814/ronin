import type { Issue } from '@apps/dashboard/src/pages/meetings/model.js';
import { Check } from './Check.js';
import { changing, isOff, type Ctx } from './ctx.js';
import { cycleField } from './cycleField.js';
import { FromNotes } from './FromNotes.js';
import { LinIcon } from './LinIcon.js';
import { Meta } from './Meta.js';
import { Result } from './Result.js';
import { Select } from './Select.js';
import { Text } from './Text.js';
import { Title } from './Title.js';

export function IssueCard({ c, i, kid = false }: { c: Ctx; i: Issue; kid?: boolean }) {
  const planning = c.planning;
  const projectField =
    !kid && planning && changing(c, i.id) ? (
      <Select
        key="project"
        c={c}
        field="project"
        id={i.id}
        value={i.project ?? ''}
        label={
          <>
            <LinIcon /> Proyecto
          </>
        }
        options={[
          ['', 'sin proyecto'],
          ...[...new Set([...(i.project ? [i.project] : []), ...planning.projects.map((x) => x.name)])].map((x): [string, string] => [x, x]),
        ]}
      />
    ) : i.project ? (
      <span key="project">
        <LinIcon /> {i.project}
      </span>
    ) : null;
  // Only where the page knows who's on the team: Linear.
  const assigneeField =
    planning && changing(c, i.id) ? (
      <Select
        key="assignee"
        c={c}
        field="assignee"
        id={i.id}
        value={i.assignee ?? ''}
        label={
          <>
            <LinIcon /> Asignado
          </>
        }
        options={[
          ['', 'sin asignar'],
          ...[...new Set([...(i.assignee ? [i.assignee] : []), ...planning.people.map((x) => x.name)])].map((x): [string, string] => [x, x]),
        ]}
      />
    ) : i.assignee ? (
      <span key="assignee">
        <LinIcon /> asignado a {i.assignee}
      </span>
    ) : null;
  return (
    <div className={`reu-pr ${kid ? 'reu-kid' : ''} ${isOff(c, i.id) ? 'off' : ''}`}>
      <div className="reu-h">
        <Check c={c} id={i.id} label="Incluir este issue" />
        <span className="reu-kind iss">issue</span>
        <Title c={c} id={i.id} value={i.title} label="Título del issue" />
      </div>
      {i.why && <div className="reu-why">{i.why}</div>}
      <Meta parts={[projectField, cycleField(c, i.id, i.cycle), assigneeField]} />
      <div className="reu-xs">
        <FromNotes c={c} k={`q-${i.id}`} cites={i.cites} />
        <Text c={c} k={`b-${i.id}`} id={i.id} label="Descripción" body={i.body} />
      </div>
      <Result c={c} id={i.id} />
    </div>
  );
}
