import { sql } from 'kysely';

// What holds an issue delegated with others (#1146), as conditions for a
// query. Kept apart: the tick's discovery (ingest.ts) asks it too.

// A row of work_waits, joined to its work_groups, whose needed issue isn't
// done: neither ronin's work of it (every change merged), nor its part of a
// spec, nor the tracker says it is. One discarded goes on being waited for,
// until someone says to start without it.
export const openWait = sql<boolean>`(
  not exists (
    select 1 from tracker_projects p cross join lateral jsonb_array_elements(p.children) c
    where p.id = work_groups.tracker_project_id and c->'ref'->>'id' = work_waits.needs_external_id and c->>'done' = 'true')
  and not exists (
    select 1 from external_refs needed join tracker_projects p on p.id = work_groups.tracker_project_id
    where needed.connection_id = p.connection_id and needed.external_id = work_waits.needs_external_id and needed.kind = 'work'
      and ((needed.entity_type = 'work' and exists (select 1 from works w where w.id = needed.entity_id and w.state = 'done'))
        or (needed.entity_type = 'task' and exists (select 1 from tasks t where t.id = needed.entity_id and t.state = 'merged')))))`;

// A work, by its row of external_refs, that doesn't start yet: its group's
// order isn't known, or it waits for another.
export const heldByGroup = sql<boolean>`exists (
  select 1 from work_group_items item join work_groups on work_groups.id = item.group_id
  where item.connection_id = external_refs.connection_id and item.external_id = external_refs.external_id and not work_groups.preview
    and (work_groups.state != 'ready' or exists (
      select 1 from work_waits
      where work_waits.group_id = item.group_id and work_waits.external_id = item.external_id and work_waits.skipped_at is null
        and ${openWait})))`;
