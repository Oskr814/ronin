# Lo que se pide en un chat y ronin no puede hacer

Cada pedido que ronin no pudo hacer en un chat queda en la tabla `chat_gaps` (#1143). No se ve en el tablero: se revisa con SQL. Cómo se guarda está en [`DESIGN.md`](DESIGN.md), en el chat con ronin.

Las filas llevan las palabras de las personas y los nombres de repositorios privados: el resultado de estas consultas no se publica. Un issue que salga de ahí se escribe con un ejemplo inventado.

## Por qué no se pudo

| `why`       | Qué pasó                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------ |
| `no-action` | ronin no tiene cómo hacerlo                                                                |
| `scope`     | Está fuera de lo que ronin ve o alcanza: otro repositorio, otra herramienta, otro sistema  |
| `failed`    | Lo intentó y no salió                                                                      |
| `rejected`  | `ronin-act` rechazó una acción que no existe o que el turno no permitía: `action` dice cuál |

Los tres primeros los anota el agente, con lo pedido en `asked` y, a veces, lo que le haría falta en `would`. `rejected` se guarda solo y no tiene `asked`: el mensaje de la persona se lee con la segunda consulta. Un mismo pedido puede dejar dos filas, la acción rechazada y lo que anotó el agente.

Las tarjetas que la persona cancela o que fallan no están aquí: quedan en `chat_actions`. Tampoco lo que se pide sobre los datos de una preview (`app.exec`) cuando no está arriba: se puede hacer al levantarla.

## Agrupados, en un rango de fechas

La fecha final no se incluye. Lo pedido se agrupa por su texto, sin distinguir mayúsculas: dos maneras de pedir lo mismo son dos filas.

```sql
select
  g.why,
  lower(coalesce(g.asked, g.action)) as requested,
  count(*) as times,
  count(distinct g.login) as people,
  array_agg(distinct w.slug) filter (where w.slug is not null) as workspaces,
  array_agg(distinct g.would) filter (where g.would is not null) as would,
  max(g.created_at) as last_at
from chat_gaps g
left join workspaces w on w.id = g.workspace_id
where g.created_at >= '2026-12-01' and g.created_at < '2027-01-01'
group by g.why, requested
order by g.why, times desc, last_at desc;
```

## Uno por uno, con el mensaje que lo pidió

```sql
select g.created_at, g.why, g.action, g.asked, g.would, g.item, g.login, g.agent, g.model,
  coalesce(m.text, s.text) as message
from chat_gaps g
left join conversation_messages m on m.conversation_id = g.conversation_id and m.n = g.message_n
left join spec_messages s on s.session_id = g.spec_session_id and s.n = g.message_n
where g.created_at >= '2026-12-01' and g.created_at < '2027-01-01'
order by g.created_at desc;
```
