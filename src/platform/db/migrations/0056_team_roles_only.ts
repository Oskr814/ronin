import { sql, type Kysely } from 'kysely';

// The team without what people.json kept (#834): a repo's grant saved
// before #713 (a set, hidden, Personalizado) becomes its role, and the
// installation's settings that no longer exist go. The default set
// (porDefecto) becomes the default role of each workspace without one.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    update team_members t
    set repos = coalesce(
      (
        select jsonb_object_agg(repo, grant_)
        from (
          select g.key as repo,
                 jsonb_strip_nulls(jsonb_build_object(
                   'role',
                   case
                     when g.value ? 'role' then g.value -> 'role'
                     when (g.value ->> 'hidden')::boolean then '"ninguno"'::jsonb
                     when g.value ? 'set' then g.value -> 'set'
                     when g.value ? 'custom' then
                       case
                         when (g.value -> 'custom' ->> 'acciones')::boolean then '"todo"'::jsonb
                         when (g.value -> 'custom' ->> 'notas')::boolean or (g.value -> 'custom' ->> 'aprobar')::boolean then '"reuniones"'::jsonb
                         else '"lectura"'::jsonb
                       end
                   end,
                   'desplegar', g.value -> 'desplegar'
                 )) as grant_
          from jsonb_each(t.repos) g
        ) normalized
        where grant_ <> '{}'::jsonb
      ),
      '{}'::jsonb
    )
    where exists (select 1 from jsonb_each(t.repos) g where g.value ?| array['set', 'hidden', 'custom'])
  `.execute(db);
  await sql`
    insert into team_settings (key, value)
    select 'workspaceDefaults', coalesce(
      (select jsonb_object_agg(w.slug, s.value) from workspaces w
        where not (coalesce((select value from team_settings where key = 'workspaceDefaults'), '{}'::jsonb) ? w.slug)),
      '{}'::jsonb
    ) || coalesce((select value from team_settings where key = 'workspaceDefaults'), '{}'::jsonb)
    from team_settings s
    where s.key = 'porDefecto'
    on conflict (key) do update set value = excluded.value
  `.execute(db);
  await sql`delete from team_settings where key in ('entrada', 'porDefecto')`.execute(db);
}

// What was rewritten reads the same: there's nothing to undo.
export async function down(): Promise<void> {}
