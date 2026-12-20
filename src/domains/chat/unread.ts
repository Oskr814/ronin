import { sql, type RawBuilder } from 'kysely';

// Whether there's something new for `login` in conversation `c`, whose
// session of theirs is `s` (none yet: they never opened it): what others
// wrote and what ronin answered since they last read it. The system's lines
// don't count, nor what isn't for them. `from`: up to where it's read or
// folded (store-parts.ts).
export const hasUnread = (login: string, from: RawBuilder<unknown> = sql`coalesce(s.read_n, 0)`) =>
  sql<boolean>`exists (
    select 1 from conversation_messages m
    where m.conversation_id = c.id
      and m.n > ${from}
      and (m.visible_to is null or m.visible_to = ${login})
      and ((m.kind = 'person' and m.author <> ${login}) or (m.kind = 'ronin' and m.status in ('done', 'failed')))
  )`;
