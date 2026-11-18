# El modelo propio de ronin y sus integraciones

Este documento es el diseño de [#501](https://github.com/Oskr814/ronin/issues/501), hecho en el hito S1 ([#512](https://github.com/Oskr814/ronin/issues/512)). Cuenta qué guarda ronin como suyo, cómo habla con Linear, JIRA, GitHub y los agentes, y cómo se pasa de los labels de hoy a ese modelo sin cortar el servicio.

Es diseño, no código. Se implementa por fases, en el orden de §12, empezando por Linear (issues), GitHub (código) y Claude (agente); las fechas están en el roadmap ([#506](https://github.com/Oskr814/ronin/issues/506)). Cuando una parte se construya, se pasa a [`DESIGN.md`](DESIGN.md) y acá se marca como hecha. Lo que este diseño tiene que respetar de seguridad se revisa contra el modelo de amenazas de S1 ([#513](https://github.com/Oskr814/ronin/issues/513)).

## 1. La decisión que cambia

Hasta acá, [`ARCHITECTURE.md`](ARCHITECTURE.md) y [`DESIGN.md`](DESIGN.md) partían de que **GitHub es la máquina de estados del trabajo**: el progreso vive en issues, PRs, labels y checks, y si la base de ronin se pierde, el trabajo se retoma desde GitHub.

Desde este diseño, **ronin es la máquina de estados, y las integraciones la reflejan.** Eso es lo que permite tener los issues en Linear o JIRA y los PRs en GitHub, y correr en local ([#500](https://github.com/Oskr814/ronin/issues/500), [#503](https://github.com/Oskr814/ronin/issues/503)).

Lo que cuesta:

- **La base pasa a ser irremplazable.** Los respaldos dejan de ser una precaución: van programados, se prueban restaurándolos y, con servidor, se guardan fuera de la máquina.
- **Algunas cosas dejan de verse en GitHub:** el estado de un trabajo, sus tareas o lo que se pidió. Se ven en ronin y en el reflejo que cada integración muestre (el estado en Linear, los labels si se dejan prendidos).

## 2. Dónde vive el estado hoy

Lo que el paso 1 de la migración (§8) tiene que leer:

| Qué | Dónde |
|---|---|
| Que ronin gestiona un issue y en qué estado está | labels `ronin`, `ronin:ready`, `ronin:in-progress`, `ronin:blocked`, `ronin:done` |
| Cómo llegó y qué tipo es | labels `ronin:issue-fix`, `ronin:portal`, `ronin:propuesta`, `ronin:idea`, `ronin:opciones` |
| Opciones del flujo | labels `ronin:stack-prs` (issue), `ronin:auto-merge` (PR) |
| Intentos y quién lo tomó | labels `ronin:attempts-N`, `ronin:runner-<id>` (hasta B2c, §8) |
| El plan y sus slices | la sección `## Slices` (checklist) en el cuerpo del issue (hasta B3, §8: desde ahí, su reflejo) |
| Lo que se pidió | comentarios con `@ronin-agent /…` o con una mención, procesados con 👀; y la tabla `commands` (#446) |
| Resultados de ronin sobre un PR | statuses `ronin/review`, `ronin/review-interna`, `ronin/fix-comments`, `ronin/thread-reply`, `ronin/spec`, `ronin/evidence` |
| Lo que ronin ya hizo | `repo_state`: claims, SHA revisados, review interna hecha o fallida, firmas de fallas, esperas de checks, bloqueos con su motivo, comentarios procesados, exploración nocturna, despliegue automático, CI alojado, asignaciones pendientes de Linear |
| Relación issue ↔ PR | `Closes #N` en el PR y la rama `ronin/<issue>/slice-N` (desde B4, §8, la línea la da la integración de issues) |
| Relación issue ↔ Linear | el comentario del bot de Linear (`<!-- linear-linkback -->`), y `Part of` / `Fixes ENG-n` en los PRs de slice |
| Pedidos, corridas, despliegues, reuniones, ajustes, presentaciones | tablas propias: ya son de ronin y no cambian |

## 3. El modelo propio

Las entidades, en términos de ronin y no de ninguna integración. Las tablas nuevas van en inglés; `commands` y `runs` se quedan con su nombre.

| Entidad | Qué es | Hoy | Tabla |
|---|---|---|---|
| **Workspace** | El espacio de un equipo: una fuente de issues, una de código, N agentes y sus miembros (§4) | la instalación entera | `workspaces`, `workspace_members` |
| **Conexión** | Una integración con su credencial: «Linear · workspace Acme», «Claude · suscripción de Ana» (§4) | `.env` y los logins de `claude` | `connections` |
| **Proyecto** | Un repo de código dentro de un workspace, con sus apps y su configuración | una entrada de `repos.json` | `projects` |
| **Elemento del tracker** | Un issue de la integración de issues que ronin ve pero no trabaja: la bandeja desde donde se delega | no existe: ronin solo ve lo que tiene label | `tracker_items` |
| **Trabajo** | Algo que se delegó a ronin, con su responsable y su referencia externa (`jira:APP-482`, `linear:ENG-12`, `github:owner/repo#552`). Guarda la clave de su tracker (`works.key`), de la que salen sus ramas, y su descripción (`works.body`), que la importación pone al día sin contarla como diferencia (plan B, B1) | un issue con label `ronin` | `works` |
| **Tarea** | Una parte de un trabajo, con su orden y su cambio | una slice del checklist | `tasks` |
| **Cambio** | Un PR, con su referencia en la integración de código; su estado, checks y revisiones se leen de ahí | un PR | `changes` |
| **Pedido** | Lo que alguien pidió desde afuera del equipo, por la API ([#509](https://github.com/Oskr814/ronin/issues/509)). Puede volverse un trabajo. El portal de pedidos deja de ser parte de ronin: pasa a ser una aplicación que habla con esa API, como cualquier otra que construya un cliente | `portal_requests`, del portal | `requests` |
| **Orden** | Lo que una persona le pide a ronin sobre un trabajo o un cambio: delegar, ajustar, destrabar, preview, review, review interna | `commands` y los comentarios | `commands` |
| **Corrida** | Una ejecución de un agente, con su transcripción y su costo | igual | `runs` |
| **Bloqueo** | Por qué un trabajo o un cambio espera a una persona, y qué lo destraba | label + `repo_state` | `blocks` |
| **Usuario** | Una persona en ronin y sus cuentas en cada integración (§5). ronin no es un usuario | el login de GitHub | `users`, `identity_accounts` |
| **Evento** | Lo que pasó, de dónde vino, quién lo pidió y qué cambió | logs sueltos | `events` |

**Las tablas ya existen** (migración `0022_own_model`, S2), con sus restricciones: los estados de cada entidad, una referencia externa por conexión, un bloqueo abierto por motivo, el origen de un trabajo (`assigned`, `spec`, `request` o `exploration`, que hoy son labels; uno que nació de un pedido apunta a él, en `requests`; si un issue de la exploración fue un hallazgo o una idea va en las opciones del trabajo) y las claves de idempotencia de `events` y `outbox`. Las conexiones son de la instalación, así que dos workspaces pueden compartir una; un agente personal es una conexión con dueño y sin credencial en el servidor. Las llena la importación (§8, paso 1, ya hecha); el núcleo todavía no las lee.

Lo que la base no impide y cuida el núcleo (y verifica la importación al comparar):

- que una tarea, su cambio y el trabajo de ese cambio coincidan: el PR de un spec no tiene tarea, por eso el cambio apunta a su trabajo directo;
- que todo trabajo tenga responsable: en la base es opcional porque la importación puede no encontrarlo (un issue asignado solo a la cuenta de ronin), y ese trabajo queda bloqueado por ese motivo; el núcleo lo exige al delegar;
- que un agente personal no sea un agente del workspace;
- `updated_at`, que pone quien escribe.

`works.attempts` y `works.runner_id` son del modelo desde B2c (§8): ronin ya no pone `ronin:attempts-N` ni `ronin:runner-<id>`, y la importación solo los copia de un issue que el modelo todavía no tiene. Los admins de la instalación siguen en `DASHBOARD_ADMINS` hasta que se diseñen con #500 y #503; el modelo tiene los de cada workspace.

Una referencia externa es siempre `integración:id` y vive en `external_refs` (entidad, conexión, id externo, URL). Lleva la conexión y no solo la integración porque dos sitios de JIRA pueden tener los dos un `APP-482`. Así un trabajo puede tener a la vez su issue de Linear y su issue de GitHub mientras dura la migración.

Los elementos del tracker son una caché de solo lectura: se llenan con `changedSince` y el filtro del proyecto (en JIRA, una JQL), y no tienen estado de ronin. Delegar uno crea su trabajo. Así se ve el trabajo de un equipo que crea todo en su tracker, aunque ronin no lo esté haciendo.

### Estados de un trabajo

```
nuevo ──► listo ──► en curso ──► en revisión ──► hecho
            (de cualquiera) ──► descartado
```

| Estado | Cuándo | Label de hoy |
|---|---|---|
| `new` (nuevo) | Se delegó a ronin y todavía no tiene un plan aprobado | `ronin` |
| `ready` (listo) | Tiene spec o plan y espera un runner | `ronin:ready` |
| `in_progress` (en curso) | Un agente lo está trabajando, o tiene una tarea sin PR | `ronin:in-progress` |
| `in_review` (en revisión) | Todas las tareas que tocan tienen su PR abierto y esperan a personas | se deduce de los PRs |
| `done` (hecho) | Todas sus tareas se mergearon | `ronin:done` |
| `discarded` (descartado) | Una persona lo descartó, o se cerró en la integración de issues | issue cerrado sin `ronin:done` |

**Bloqueado no es un estado.** Un trabajo o un cambio está bloqueado mientras tenga un bloqueo abierto en `blocks`, que es el único lugar que lo dice: con su motivo, qué lo destraba, quién lo resolvió y cuándo. Puede tener varios a la vez (una pregunta sin responder y la cuota acabada), y sigue bloqueado hasta que se resuelvan todos. Mientras tanto se queda en el estado en que estaba, así que destrabarlo no tiene que recordar a cuál volver. El tablero lo muestra como «Bloqueado», y el label `ronin:blocked` pasa a ser un reflejo de que hay un bloqueo abierto (la importación lo lee para crear el bloqueo, con el motivo de `repo_state`).

Una tarea va `pending → in_progress → in_review → merged | discarded`. Cada cambio de estado de un trabajo o una tarea es un evento, y solo el núcleo lo escribe: las integraciones proponen (llegó un merge, cerraron el issue) y el núcleo decide.

**El núcleo ya existe** (S3, paso 3), en [`src/domains/work/`](../src/domains/work/), aunque todavía nadie lo llama fuera de los tests:

- **Mover** (`work.ts`): `moveWork`, `moveTask` y `moveChange` cambian el estado dentro de la transacción de quien llama y dejan su evento (`work.state`, `task.state`, `change.state`, con `from` y `to`). Ir al estado en que ya está no escribe nada; un movimiento que la máquina de estados no deja (`states.ts`) es un `InvalidMoveError`. Además del diagrama: un trabajo pasa de `new` a `in_progress` sin plan (un arreglo de una sola slice) y de `in_progress` a `done` si la última tarea se mergea mientras otra seguía en curso; una tarea vuelve a `pending` si su corrida se rinde y salta de `pending` a `in_review` si el PR se abrió a mano; un cambio cerrado se puede reabrir. `done` y `discarded` cierran el trabajo (`closed_at`). La importación no pasa por acá: copia lo que dicen los labels.
- **Bloquear** (`blocks.ts`): `openBlock` abre el bloqueo de un motivo o pone al día el que está abierto (`block.opened` o `block.updated`), y con `append` suma a una lista de `unblock` en vez de reemplazarla (las filas fallidas del outbox). `resolveBlock` lo resuelve con quién lo hizo (`block.resolved`). Un bloqueo con `unblock.resolveAt` se resuelve solo cuando llega esa hora (`resolveDueBlocks`): es como vuelve la cuota de un agente (`quota_exhausted`, `domains/model/quota-blocks.ts`). La importación y el outbox abren y cierran sus bloqueos con esto.
- **Los eventos** (`events.ts`): `recordEvent`, con de dónde vino (`source`), a nombre de quién y con qué perfil.

## 4. Los roles y el contrato

Cada integración declara qué roles cumple. Una puede cumplir varios: GitHub es código y, en un repo sin Linear, también issues.

| Rol | Qué aporta | Ejemplos |
|---|---|---|
| **Issues** | Los trabajos: leerlos, reflejar su estado, comentar, asignar | Linear, JIRA, GitHub Issues |
| **Código** | Repos, ramas, PRs, checks, revisiones, merge | GitHub; después, GitLab |
| **Agente** | Correr una tarea en un worktree y devolver el resultado | Claude, Codex |
| **Avisos** | Avisar a personas, con acciones rápidas | Correo; después, Slack |
| **Pedidos (hacia afuera)** | Una API para que otros sistemas creen y sigan pedidos | #509 |
| **Acceso** | Cómo se llega al tablero y a las previews | Tailscale |

El contrato de un rol es el mismo para todas las integraciones que lo cumplen:

- **Capacidades:** qué sabe hacer, por ejemplo si un tracker tiene subtareas o si el código tiene auto-merge propio. El núcleo pregunta antes de usar algo opcional, y nunca por el nombre de la integración.
- **Lecturas:** listar y traer, con un cursor para pedir solo lo que cambió.
- **Escrituras:** idempotentes, con una clave propia, para que reintentar no duplique un comentario o un PR. La integración guarda la clave donde pueda (un marcador oculto en el comentario, la rama del PR) y antes de escribir busca si ya está.
- **Eventos:** webhooks si los hay, o polling con el cursor. El núcleo no distingue de dónde vino un evento.
- **Credenciales:** qué tipo pide (token, OAuth, app) y con qué alcance mínimo. El agente nunca las recibe en crudo (§9).
- **Actor:** con qué perfil de credencial escribe (§5) y si esa cuenta distingue a ronin de una persona (`distinctActor`). Si no la distingue, toda escritura lleva la firma visible.
- **Cuotas:** cuánto queda y cuándo se reinicia, si lo sabe ([#508](https://github.com/Oskr814/ronin/issues/508)). Cada integración calcula la suya y la escribe en el registro de cuotas (`platform/quotas/quotas.ts`, `docs/DESIGN.md` §15.6.1), que no conoce a ninguna: solo guarda, lee y frena. Va por recurso (`claude:<cuenta>`, `github-api:<login>`, `actions:<repo>`), y las reglas de cada una viven con ella (`integrations/claude/quota.ts`, `integrations/github/quota.ts`). La clave de una cuenta de Claude es la de su conexión de agente. Lo que expone el contrato es `QuotaView` (`common.ts`): si se agotó, cuánto se usó y cuándo vuelve. La dan el agente (`quota()`, su suscripción) y el código (`quota()`, las llamadas a la API que le quedan a la credencial de la conexión); `null` si la integración no sabe decirlo.

**El contrato ya está en código** (S2), en [`src/platform/integrations/contract/`](../src/platform/integrations/contract/): lo común y los errores (`common.ts`, `errors.ts`) y un archivo por rol (`issues.ts`, `code.ts`, `agent.ts`, `notify.ts`). Los roles de acceso y de pedidos quedan para cuando se construyan. Lo que se decidió al cerrar los borradores de S1:

- **La referencia lleva la conexión, no la integración:** `ExternalRef` es `{ connectionId, kind, id, url? }`, como `external_refs`. `kind` es del contrato y no de la integración: `work`, `change`, `comment` o `notification`, así el issue de un trabajo es `work` en GitHub, en Linear o en JIRA. `IdentityRef` es una cuenta en esa integración (`{ id, login? }`).
- **Errores tipados, iguales para todos los roles:** `IntegrationError` con un código (`not_found`, `conflict`, `unauthorized`, `forbidden`, `rate_limited`, `quota_exhausted`, `unsupported`, `no_transition`, `invalid`, `transient`) y `resetAt` cuando la integración sabe cuándo vuelve. Solo `rate_limited` y `transient` se reintentan con la misma clave; lo demás se vuelve un bloqueo. `no_transition` es el «no hay camino» de JIRA.
- **Las lecturas paginan:** `changedSince` devuelve `{ items, next, hasMore }`; con `hasMore` se lee otra vez enseguida. Releer con `next` sin cambios no trae nada, y lo que cambió vuelve una vez, como está ahora. Lo que ronin mismo escribió también vuelve: el núcleo lo reconoce por sus tablas (§5).
- **`distinctActor` es del actor, no de las capacidades de cada rol:** toda conexión expone `actor` (`profile`, `distinctActor`, `identity`), y `distinctActor` sale del perfil: falso solo con `personal`. La firma visible la pone el núcleo, que sabe a pedido de quién va cada escritura; la integración guarda la clave de idempotencia donde pueda.
- **Una operación opcional existe si y solo si su capacidad lo dice:** `reflectTasks` salvo con `tasks: 'none'`, `proposals` con `proposals` (issues), `setAutoMerge` con `nativeAutoMerge` (código). `tasks` dice cómo muestra el tracker las tareas: como subtareas (`subtasks`), como el checklist de la descripción (`checklist`, GitHub Issues) o no las muestra (`none`).
- **Crear un trabajo (B7a):** `create(work, key)` lo crea en el tracker con su título, su descripción, sus etiquetas y su asignado, una vez por clave: la clave va en un marcador al final de la descripción, y se busca antes de crear (GitHub Issues, entre los últimos issues que abrió esa cuenta en el repositorio del proyecto; Linear, en el equipo). `updateBody` cambia la descripción y conserva el marcador. Lo usa `createTrackerWork` (`domains/model/tracker-work.ts`): crea el trabajo en el tracker del workspace del repositorio, cualquiera sea, y en el modelo en el momento, con su origen (`request`, `exploration`, `spec`), su pedido y sus opciones, sin esperar a una importación. Delegarlo queda en quien lo llama (`ModelWrites.delegate`). El portal, las exploraciones, las reuniones y `/spec` pasan a usarlo en B7b–B7f.
- **La línea que ata un cambio a su trabajo la da la integración de issues:** `changeReference(ref, { closes, project })`, una sola línea que cierra el trabajo al mergearse o solo lo enlaza, como la lee ese tracker (`Closes #12` en GitHub Issues, `Fixes ENG-12` en Linear). El núcleo la pone arriba en la descripción del cambio que abre (B4, §8).
- **El reflejo de un trabajo es su estado y si está bloqueado:** `reflectState(ref, { state, blocked })`. Cómo se ve el bloqueo es de cada integración: en GitHub, un label. `get` y `changedSince` dicen `blocked` como lo muestra el tracker, también si una persona lo cambió a mano.
- **`openChange` no lleva clave:** la rama es la clave natural; abrir otra vez una rama con un cambio abierto devuelve ese cambio. Una rama cuyo cambio se cerró puede abrir otro.
- **`merge` solo a nombre de una persona:** con la cuenta propia de la integración (si es distinta de una persona) dice `forbidden`. Con `personal` la cuenta es la del dev, así que el dev puede mergear. Mergear algo ya mergeado no hace nada, y `expectedHeadSha` evita mergear un head que nadie aprobó (`conflict`). El auto-merge sigue la misma regla: `setAutoMerge(ref, persona)`.
- **El agente:** `run(task, workspace)` corre en un `AgentWorkspace` (el worktree; no es el workspace de ronin). Una corrida que termina mal es un resultado (`failed`, `timed_out`), no un error; los errores son para no correr: `quota_exhausted` con `resetAt`, o `unsupported` si la tarea pide una capacidad (`needs`) que el agente no tiene.
- **Avisos:** `send(to, { subject, text, actions? }, key)`. Sin la capacidad `actions`, un aviso con acciones dice `unsupported` y el núcleo pone los enlaces en el texto.

El rol de código no tiene `merge` como ronin: el gate de aprobación sigue siendo de una persona (`merge` lleva su identidad), salvo el auto-merge que esa persona pidió.

### Workspaces y conexiones

Una **integración** es el adaptador: el código que sabe hablar con Linear, JIRA, GitHub o Claude, y se escribe una vez. Una **conexión** es una instancia de esa integración con su credencial y su perfil (§5): «Linear · workspace Acme», «JIRA · un sitio de Atlassian», «Claude · suscripción de Ana», «Claude · API key del equipo», «Codex · cuenta de Beto». Una integración puede tener N conexiones.

Un **workspace** de ronin, como uno de Linear, junta lo que trabaja un equipo:

| Rol | En un workspace | Por qué |
|---|---|---|
| **Issues** | Una conexión, con su alcance (un equipo de Linear, una JQL de JIRA) | Dice *dónde vive* el trabajo. Ver issues de otra fuente es otro workspace |
| **Código** | Una conexión; los proyectos son repos de ella | El código vive en un lugar |
| **Agente** | N conexiones disponibles | Dice *quién hace* el trabajo, y se elige en cada orden |

Mientras dura la migración (§8), un workspace con Linear sigue reflejando en los issues de GitHub, pero eso es un reflejo, no una segunda fuente.

**Lo obligatorio** (el plan del 15 de noviembre, en #501): un workspace necesita una conexión de issues, una de código y al menos un agente, las dos últimas con su credencial (`readiness`, en `registry/credentials.ts`). Mientras le falte alguna, ronin no toma trabajo en sus repos: el tick y las corridas de un evento los saltan (`integrationsReady`, en `apps/api/tick/tick.ts`) y lo dicen en el log, y el snapshot trae qué falta (`integrations`). **Los issues se eligen a mano:** la importación no los pone. Hasta que llegue Ajustes → Workspaces, `pnpm connections use-github-issues` los pone en GitHub Issues, sobre la conexión de código, y queda un evento `workspace.issues_chosen` con quién. La migración 0029 vació los que la importación había puesto, así que cada instalación hace esa elección, también las que ya existían. Una persona puede ser miembro de varios workspaces; sus cuentas enlazadas (§5) son suyas, no de un workspace. **Linear se conecta por workspace** (el plan del 16 de noviembre, en #501): una conexión por organización, con su API key sellada, y el equipo del workspace en `issues_scope.linear` (DESIGN.md 19.13). Desde B6c se elige como la integración de issues (`useLinearIssues`, *Usar Linear*, `pnpm connections use-linear`). Toma trabajo cuando su key abre y el workspace eligió un equipo suyo (`readiness`). El registro arma `LinearIssues` con ese equipo: una conexión sirve a un equipo, y dos workspaces con equipos distintos sobre la misma conexión dan un error que lo dice. Una conexión de Linear escribe como la persona de su key (`actor_profile` `personal`; la migración 0033 lo pone en las que ya había). La importación lee la conexión de issues del workspace y la de los trabajos que siguen abiertos de antes (`issuesConnectionsOf`), así que un issue cerrado en Linear termina su trabajo como uno cerrado afuera. Un cierre le gana a lo que ronin tiene por reflejar: abre el bloqueo de cerrado afuera aunque haya una reflexión esperando, borra las que no salieron, y mientras el trabajo siga cerrado afuera no se refleja nada (`reflectWork`), así una corrida que sigue no lo vuelve a abrir. Un trabajo delegado que todavía no empezó, cerrado afuera, termina descartado, y al terminar se resuelven todos sus bloqueos, como cuando una persona lo cierra desde el tablero. El planificador no toca un trabajo con un bloqueo que lo frena (`ModelWrites.stopped`), aunque el tick lo haya arrancado en la misma pasada. Y como la lectura de lo que cambió va por un cursor de fechas que se puede pasar un cierre, el tick, que lee cada trabajo que toma (`get`), le abre el bloqueo de cerrado afuera a uno que encuentra cerrado (`applyTracked`). B6d suma al contrato de issues dos métodos opcionales: `openWorks`, los issues abiertos del alcance, que el tablero ofrece para delegar, y `linkChange`, el cambio como un enlace en el tracker, para uno que no lo ve solo (Linear, con `attachmentLinkURL`; GitHub Issues no lo tiene). **Una instalación puede tener varios workspaces**, también la personal, cada uno con sus repos e integraciones (`domains/model/workspaces.ts`, DESIGN.md 19.14): la importación arma `default` y pone ahí los repos nuevos, y desde Ajustes → Workspaces se crean otros y se mueven repos, con sus trabajos y pedidos. `readiness` es de cada workspace: el de un repo, o `workspacesReadiness` para todos.

**El registro de conexiones ya existe** (S3, paso 1), en [`src/platform/integrations/registry/`](../src/platform/integrations/registry/): `resolveIntegration(connectionId, rol)` devuelve el adaptador de esa conexión para ese rol, armado desde su fila de `connections` y guardado mientras dura el proceso (`forget` lo vuelve a armar). Hoy arma los roles de issues y de código de GitHub y el de agente de Claude; el de avisos llega con su adaptador, y mientras tanto dice `unsupported`, como una conexión de otra integración. De la fila sale:

- **La integración:** la columna `integration`: `github` o `claude`.
- **La credencial:** si hay `credential_sealed`, se abre con `RONIN_CONNECTIONS_KEY` (`platform/crypto/sealed.ts`, propósito `connection-credential`), la única clave de las integraciones que queda en `.env`; sin ella, o sellada con otra, dice `unauthorized`. Las credenciales que vivían afuera pasan una vez a su conexión (`migrateCredentials`, en `registry/credentials.ts`): el token de GitHub de la variable que nombra `config.tokenEnv` y el de cada cuenta de Claude. Al arrancar, el servidor y el runner abren la de la conexión de código y la dejan en `RONIN_GITHUB_TOKEN` y `GH_TOKEN` (`registry/boot.ts`), así `gh`, `git` y los procesos que lanzan la heredan como antes; desde ahí vale la de la conexión, y la de `.env` ya no se lee. En modo personal, el `gh auth token` que `local.sh` le pasa al contenedor en cada arranque (por el entorno, no por `.env.personal`) se vuelve a sellar si cambió. Si no, mientras no pasó, con `credential_kind` `token`, `config.tokenEnv` nombra la variable de entorno que tiene el token: el valor nunca va a la fila. Sin el token dice `unauthorized` y nombra la variable que falta. Una GitHub App (`app`) dice `unsupported` hasta S4.
- **El actor:** `actor_profile`, y la cuenta de `config.userId` y `config.login`. Sin `userId`, pregunta `GET /user` una vez con el token de la conexión, y tiene que coincidir con `config.login`; no lo escribe en la fila.
- **Lo de cada rol:** `config.issues` (`repos`, `states`, `webhooks`) y `config.code` (`nativeAutoMerge`, `mergeMethod`, `webhooks`). Sin `config.issues.repos`, los issues cubren los repos de los proyectos de los workspaces que usan la conexión para sus issues; se leen al armarla.
- **Las cuotas:** el cliente de la conexión pasa el límite de cada respuesta al registro de cuotas, que solo guarda el del token propio de ronin (`platform/github/rate-limit.ts`).
- **Claude:** una conexión `claude` es una cuenta de una suscripción (`credential_kind` `subscription`, `config.account` y `config.claudeConfigDir`, como las escribe la importación) y su rol de agente es un `ClaudeAgent`, como cuenta de servicio salvo que la fila diga `personal`. El token de la cuenta es la credencial de su conexión, que pone y quita Ajustes (`platform/claude/claude-tokens.ts`). Otra credencial (una API key) dice `unsupported`, porque no hay respaldo por API, y sin `config.account` dice `invalid`.

**Mergear como la persona:** `merge` y `setAutoMerge` van con el token de quien mergea. El registro busca su cuenta en `identity_accounts` (por el id de la cuenta o por su login), el usuario de ronin detrás (que no esté desactivado) y el token de su sesión abierta en el tablero (`dashboard_sessions` y `dashboard_tokens`, sellado con la firma del tablero). Sin cuenta enlazada o sin sesión, dice `unauthorized`: tiene que entrar al tablero para mergear. Con `personal`, el dev mergea con el token de la conexión, que es el suyo. Quien da el token es una interfaz (`PersonTokens`), así la instalación local (S3, paso 4) puede dar el del dev.

**Agentes del workspace y agentes personales:**

- **Del workspace:** los configura un admin en el servidor (una API key, una cuenta del equipo) y los pueden usar los miembros que su acceso diga: todos, un rol o una lista de personas (`agent_grants`).
- **Personales:** una persona los configura en su instalación local (su suscripción de Claude, su Codex) y viven solo ahí: la credencial no sale de su máquina y las corridas se hacen en ella. Solo corren lo que esa persona pide o decide, en cualquiera de sus workspaces. Nadie más los puede elegir, ni un admin, y no se prestan.

Que un agente personal corra en la máquina de la persona significa que su instalación local se conecta al workspace del servidor: el servidor sigue siendo la máquina de estados, y la instalación local toma las tareas que le tocan a su dueño y devuelve el resultado. Si la máquina está apagada, esas tareas esperan, y el tablero lo dice.

**Qué agente corre:**

- Quien da una orden elige entre los agentes a los que tiene acceso: los suyos y los del workspace que le tocan. Si no elige, se usa su agente por defecto y, si no tiene, el del workspace.
- Un trabajo se termina con el agente con que empezó: todo lo que corre sobre él, lo pida una persona o no (atender una review, reintentar), usa ese agente. Solo cambia si su responsable lo pasa a un agente del workspace, y de ahí en adelante sigue con ese.
- Lo que corre sin trabajo ni persona (la exploración nocturna) usa el agente por defecto del workspace. Si no hay uno, no corre.
- No hay respaldo automático: el núcleo no le manda una tarea a un agente sin las capacidades que pide, y si la cuota de un agente se acabó (#508) el trabajo queda bloqueado con su motivo, para que su responsable decida. El bloqueo ya se abre (`quota_exhausted`, que se resuelve solo cuando vuelve la cuota, `docs/DESIGN.md` §15.6.1). Que lo decida su responsable llega con la asignación de trabajos a agentes (S4).

## 5. Usuarios, responsables y actores

Hoy la cuenta `ronin-agent` junta tres cosas, y ronin se reconoce a sí mismo por ese login: ignora los comentarios que manda, trata como suyos los PRs que abre y los hilos que empieza. Eso deja de servir cuando no hay una cuenta que sea ronin: en una organización que no quiere un usuario bot, o en una instalación individual que escribe con el token del dev. El diseño las separa:

| Concepto | Qué es | Dónde vive |
|---|---|---|
| **Responsable** | La persona a cargo de un trabajo: aprueba, destraba, responde | Un usuario de ronin |
| **Ejecutor** | El agente que hace el trabajo | Una corrida (`runs`), no una identidad |
| **Actor** | Con qué cuenta aparece cada escritura en una integración | El perfil de credencial de esa integración |

**Delegar, no asignar a ronin.** Un trabajo se delega a ronin con un responsable. En la integración de issues el asignado sigue siendo esa persona, así que no hace falta un usuario «ronin» en JIRA o Linear, ni un asiento. El tablero lo muestra como «responsable Ana · lo trabaja ronin».

**Los usuarios son de ronin.** `users` guarda a las personas y `identity_accounts` sus cuentas en cada integración (GitHub, Linear, JIRA). Con servidor, se entra al tablero con una integración que sepa autenticar (la GitHub App, Atlassian, Linear): si nadie tiene esa cuenta enlazada, se crea el usuario. Las demás cuentas se enlazan entrando con cada una; ronin no adivina un enlace por el correo o el nombre (en JIRA el correo suele estar oculto: la cuenta es el `accountId`). Una instalación individual tiene un solo usuario, el dev.

**El actor depende de la instalación, no del núcleo.** Cada integración se configura con un perfil de credencial:

| Perfil | Ejemplo | Cómo aparece lo que escribe ronin | `distinctActor` |
|---|---|---|---|
| `app` | GitHub App con servidor; una app de Linear o de Atlassian | `ronin[bot]`, la app | sí |
| `service_account` | Una cuenta bot, como `ronin-agent` hoy | esa cuenta | sí |
| `personal` | El token del dev, sin servidor (#503) | el dev | no |

- **GitHub, con servidor: una GitHub App.** Escribe con un token de instalación: sin asiento y con permisos por repo. La misma App hace el login del tablero y actúa a nombre de cada persona (aprobar, revisar) con sus tokens de usuario. Reemplaza a la OAuth App y a la cuenta `ronin-agent`, y trae los webhooks sin túnel ([#401](https://github.com/Oskr814/ronin/issues/401)).
- **Linear y JIRA:** una app con OAuth para leer, comentar y mover estados.

**Toda escritura sabe a nombre de quién va.** Cada pendiente del `outbox` lleva `on_behalf_of` (el usuario que lo pidió, o el responsable si lo decidió el núcleo) y `acting_as` (el perfil con que sale), y los dos quedan en `events`.

**ronin reconoce lo suyo por sus tablas, nunca por el autor.** Un PR es de ronin si está en `changes`; un comentario, si está en `external_refs` o lleva el marcador oculto de su clave de idempotencia (§4). Con un actor que no lo distingue, todo lo que escribe lleva además una firma visible: un pie «🤖 ronin, a pedido de @ana» en comentarios y PRs, y un trailer `Ronin-Run: <id>` en los commits. Así los comentarios y los PRs hechos a mano por el dev siguen siendo suyos, aunque salgan de la misma cuenta. La firma la pone el despacho de la salida (§7), no quien anota la escritura: sale de `on_behalf_of` y de la cuenta de esa persona en la integración de la conexión (`identity_accounts`, por su sitio), «a pedido de @ana»; sin cuenta enlazada, su nombre («a pedido de Beto»), y sin persona detrás, solo «🤖 ronin». Va en los comentarios (de issues y de código) y en la descripción de un PR al abrirlo o al cambiarla, debajo de una raya (`---`), y una vez: reenviar el mismo texto no la repite. Los estados, las asignaciones, los checks y los avisos no la llevan. **En modo personal** ([#503](https://github.com/Oskr814/ronin/issues/503)) también la lleva lo que todavía no sale por el outbox (`signed` en `platform/github/github.ts`): comentarios, respuestas, reviews y sus comentarios, la descripción de un PR que abre o edita y un issue que abre, siempre «a pedido de» el dev; una firma vieja en un texto releído y editado se reemplaza (`withSignature`). Lo que el dev escribe desde el tablero, con su sesión, no la lleva: es suyo. El trailer lo pide el prompt de cada corrida (`Ronin-Run: <id de la corrida>`), y `git.push` rechaza un commit sin una línea `Ronin-Run:`, para que el agente lo corrija.

**El gate de aprobación con `personal`:** GitHub no deja aprobar un PR propio. Si la rama exige una review, la aprueba otra persona; sin esa protección, el gate es que el dev mergee.

## 6. Quién manda en cada dato

| Dato | Fuente | El resto |
|---|---|---|
| Título, descripción, asignación a personas, prioridad | Integración de issues | ronin lo lee; si lo cambia, lo escribe ahí |
| Que un trabajo se delega a ronin, y su responsable | **ronin** | Se delega desde ronin (o se propone desde la integración, §12); la integración de issues lo refleja con el estado y pone al responsable como asignado |
| Estado del trabajo | **ronin** | La integración de issues lo refleja moviendo el suyo, con un mapeo configurable por equipo (en curso → *In Progress*, en revisión → *In Review*, hecho → *Done*). En JIRA el mapeo es a transiciones, que dependen del estado actual y del tipo de issue y pueden pedir campos (la resolución): si no hay camino, se vuelve un bloqueo con su motivo |
| Tareas | **ronin** | El tracker las muestra como puede: subtareas, o el checklist de la descripción en GitHub Issues. Una edición a mano del checklist se pisa en el reflejo siguiente |
| Estado, checks y revisiones de un cambio | Integración de código | ronin lo lee. Una review que pide cambios en un PR de ronin se atiende sola: es estado del PR, no una orden |
| Aprobar | Integración de código (una review) | El tablero aprueba a nombre de la persona, como hoy |
| Órdenes, corridas, bloqueos, pedidos | **ronin** | — |

**Ante un conflicto, gana la fuente.** Un trabajo cerrado en Linear con su PR abierto pasa a descartado, y el PR queda abierto con un aviso en el tablero: ronin no cierra un PR por su cuenta. Un estado movido a mano en el tracker (por ejemplo, de *In Progress* a *Todo*) no mueve el de ronin: en la siguiente salida se vuelve a reflejar el de ronin, y el tablero muestra que alguien lo cambió. Eso es lo que hace por defecto; un equipo que trabaja desde su tracker puede querer que ese movimiento pause el trabajo, y queda abierto (§12).

## 7. Sincronizar

- **Entrada:** eventos (webhooks o polling) más una conciliación periódica con el cursor (`sync_cursors`, uno por integración y proyecto), porque los webhooks se pierden: pasó en octubre. Cada evento de entrada se anota en `events` antes de aplicarse, y aplicarlo dos veces no cambia nada.
- **Salida:** una tabla de pendientes (`outbox`). El núcleo anota la escritura en la misma transacción en que cambia el estado; un proceso la manda, la marca hecha y, si falla, la reintenta con la misma clave y espera creciente. Una que no sale en un día se vuelve un bloqueo con su motivo.

  **Ya existe** (S2), en [`src/domains/outbox/`](../src/domains/outbox/), probada contra Postgres con las falsas de §10; todavía nada la usa, porque el núcleo que anota las escrituras llega en S3:

  - **Anotar:** `enqueueWrite(trx, { connectionId, operation, payload, key, onBehalfOf, actingAs?, concerns })`, dentro de la transacción del núcleo. `concerns` es el trabajo o el cambio de que se trata (las columnas `entity_type` y `entity_id` del `outbox`, migración `0023_outbox_entity`), donde se abre el bloqueo si la escritura no sale. Sin `actingAs` vale el perfil de la conexión. La misma clave otra vez no hace nada: vale la primera.
  - **Las operaciones** son una tabla tipada (`operations.ts`), una por escritura del contrato: `issues.comment`, `issues.reflectState`, `issues.assign`, `issues.reflectTasks`, `code.openChange`, `code.updateChange`, `code.comment`, `code.setStatus` y `notify.send`. El despacho no corre nada que no esté ahí. `merge` y `setAutoMerge` no están: son un acto de una persona desde el tablero, con su identidad y en el momento (el gate de §4), no una escritura que espera en la cola. Una operación opcional que la conexión no tiene (`reflectTasks` con `tasks: 'none'`) falla como `unsupported` sin llamarla. Un aviso con acciones a un canal sin la capacidad `actions` sale con los enlaces en el texto.
  - **Despachar:** `dispatchOutbox(db, { registry, clock? })` es la única entrada: manda lo que toca, de a tandas, hasta que no queda nada o llega a un máximo. `registry` resuelve cada conexión a su integración del rol de la operación: en producción, el registro de conexiones (§4, `connectionRegistry()`), que también se prueba de punta a punta con los adaptadores de GitHub contra el simulado. La llama un trabajo `outbox` de la cola (`apps/api/jobs/outbox.ts`), que el planificador encola cuando hay una escritura que toca (`hasDueWrites`), uno a la vez; sin nada que mandar, no encola nada. Toma las filas con `for update skip locked`, así dos despachadores a la vez no mandan la misma, y las pasa a `sending` con un plazo (5 minutos): una que quedó en `sending` porque su despachador murió vuelve a tocar al vencer el plazo. Cada toma suma un intento, y el número de intento es su ficha: un despachador al que se le venció el plazo no puede cerrar una fila que otro ya tomó.
  - **Al menos una vez, nunca dos en efecto:** una escritura puede llegar dos veces a la integración (un despachador que murió después de mandarla, un plazo vencido), y la clave de idempotencia (§4) hace que la segunda no escriba nada.
  - **En orden por cosa:** las escrituras sobre el mismo trabajo o cambio, por la misma conexión, salen en el orden en que se anotaron; una espera mientras haya otra más vieja sin terminar, así un título reintentado no pisa uno más nuevo. También espera detrás de una más vieja que falló mientras su bloqueo siga abierto: una persona decide si esa sale o no, y después salen las que esperaban. Las que no son de un trabajo o un cambio no esperan a nadie.
  - **Si sale:** `done` con `done_at`, un evento `write.sent` (con `on_behalf_of`, el perfil con que salió de verdad y la clave como `dedupe_key`) y, si la escritura devolvió una referencia (un comentario, un PR, un aviso), se guarda en `external_refs` sobre su trabajo o cambio, con el `kind` que dio la integración: así ronin reconoce el comentario como suyo (§5).
  - **Si falla y reintentar puede servir** (`rate_limited`, `transient`, o un error que no es de integración): vuelve a `pending` con la misma clave, espera 1 minuto, 2, 4… hasta una hora, o hasta el `resetAt` de la integración si es más tarde, y anota `last_error`.
  - **Si no** (`unauthorized`, `forbidden`, `not_found`, `conflict`, `no_transition`, `quota_exhausted`, `unsupported`, `invalid`): `failed`, un evento `write.failed` y un bloqueo `write_failed` en su trabajo o cambio, con la operación y el error en `detail`. Un segundo fallo sobre la misma cosa se suma al bloqueo abierto (uno por cosa y motivo): `unblock.outbox` lista las filas. El bloqueo lo abre el núcleo (`domains/work/blocks.ts`).
  - **Destrabar:** `unblockWrites(trx, cosa, motivo, 'retry' | 'discard', { by })` resuelve el bloqueo `write_failed` o `write_expired` a nombre de quien lo hizo. Con `retry`, sus filas vuelven a `pending` y salen ya; con `discard`, quedan `failed` y no salen. Cada fila deja un evento (`write.retried` o `write.discarded`), y el día de plazo vuelve a contar desde ahí para ellas y para las que esperaban, así no vencen apenas salen. Desde el tablero lo llaman *Reintentar* y *Descartar* (§8, paso 3).
  - **Un día sin salir:** al tomarla, una escritura anotada hace un día o más no se manda: `failed`, `write.expired` y un bloqueo `write_expired` con el último error. Ninguna espera llega más allá de ese día.
- **Polling sin servidor** ([#503](https://github.com/Oskr814/ronin/issues/503), `platform/integrations/github/probe.ts` y `scheduleProbes` en `apps/api/jobs/scheduler.ts`): sin webhooks, el planificador sondea cada repo cada minuto mientras un trabajo suyo está en curso o en revisión, y cada 10 si no. La sonda pide la primera página de issues por fecha de cambio con el `ETag` de la anterior: un issue o PR que cambió (un label, un comentario, un push, un cierre) la cambia, y si nada cambió GitHub responde 304, que no cuenta en el límite. Lo que no mueve la fecha de un PR (un check que termina, la decisión de una review, un conflicto) lo ve una consulta GraphQL de los PRs abiertos de ronin, solo cuando algún trabajo espera algo: un punto de los 5000 por hora. Si algo cambió, encola un tick de ese repo solo y avisa al tablero por el bus de eventos, con los números que pudo saber, para que vuelva a leer lo que está abierto (#641). El tick de todos los repos cada `TICK_INTERVAL_MINUTES` sigue siendo la conciliación. Los eventos del repo y el aviso desde un servidor quedan para cuando la instalación local se enlace a un workspace (§12).
- **El planificador** decide con el modelo, no leyendo labels: la conciliación de hoy (el tick) pasa a ser «traer lo que cambió, aplicarlo y decidir».

## 8. Pasar de labels al modelo, sin cortar

Por proyecto, con una marca en su configuración. Cada paso se puede apagar y volver al anterior:

1. **Importar:** un script idempotente lee los labels, los checklists, `repo_state` y `commands`, y arma el modelo. Se compara contra GitHub en cada tick, y las diferencias se anotan, hasta que coinciden una semana seguida. **Hecho** (`domains/model/`); ver abajo.

### Paso 1: la importación

**Cómo se prende.** Por proyecto, con `"model": { "import": true }` en su entrada de `repos.json`. Con la marca, el planificador encola una pasada por hora (a y cuarto, lejos del tick) como un trabajo `model-import` propio, de a uno. A mano, con o sin la marca: `pnpm model:import --repo owner/name [--dry-run] [--days N] [--status]` (en la imagen, `node dist/apps/cli/model-import.js …`). `--dry-run` hace todo en una transacción y la deshace.

**Qué lee.** De GitHub, una consulta GraphQL por página con cuatro listas: los issues abiertos con `ronin`, los cerrados en los últimos 30 días (`--days`), los PRs abiertos y los cerrados o mergeados en esos días, con labels, cuerpo, asignados, los primeros comentarios de cada issue (el linkback de Linear) y los últimos de cada PR (dónde arrancó el trabajo de un spec). Un repo con menos de 50 de cada cosa es **una llamada**; los PRs que nombra un checklist y no vinieron en las listas (slices viejas) son **una más**, por número. De la base: `repo_state` (los motivos de los bloqueos), `portal_requests` y `portal_users`, y `commands` (quién dio órdenes). Nada se escribe en GitHub.

**Qué arma.** Todo en una transacción por pasada:

| Hoy | En el modelo |
|---|---|
| La instalación | Un workspace, `default`. Sus admins son `DASHBOARD_ADMINS` |
| `RONIN_GITHUB_TOKEN` | Conexión GitHub (issues + código), `service_account`: escribe la cuenta de ronin. La GitHub App, si está, solo da el token de lectura de los agentes, y queda anotada en `config` |
| Cada `linear.apiKeyEnv` distinto | Una conexión Linear (issues). Un repo sin Linear en `repos.json` cuyos issues tienen el linkback usa una conexión «Linear · solo enlaces» |
| Cada cuenta de Claude (`claudeConfigDir` de cada repo) | Una conexión de agente y un agente del workspace; `default`, si está, es el agente por defecto. Un trabajo nuevo empieza con el de su proyecto |
| Cada entrada de `repos.json` | Un proyecto, con la entrada en `config` (nombra variables, nunca sus valores) |
| Un login de GitHub visto (asignados, `commands.requested_by`, `DASHBOARD_ADMINS`), salvo el de ronin | Un usuario con su cuenta de GitHub (`external_id` = el login) y miembro del workspace |
| Cada fila de `portal_requests` | Un pedido (`channel` `portal`, `legacy_portal_number`, el estado del portal como texto), sin el token sellado del dev |
| Issue con `ronin` | Trabajo, con su issue en `external_refs` (`kind` `work`, `owner/repo#N`) |
| `ronin:portal` / `ronin:propuesta` / `ronin:issue-fix` / ninguno | Origen `request` (con su pedido, por el issue que guarda el pedido o el marcador `<!-- ronin:portal P-N -->`) / `exploration` / `assigned` / `spec`, en ese orden |
| `ronin:idea`, `ronin:stack-prs` | `options`: `{ "exploration": "finding" \| "idea" }`, `{ "stackPrs": true }` |
| `ronin` / `ronin:ready` / `ronin:in-progress` / `ronin:done` / cerrado sin `ronin:done` | `new` / `ready` / `in_progress` o `in_review` / `done` / `discarded` |
| `ronin:blocked` | Un bloqueo abierto `labeled`, con el motivo de `repo_state` en `detail`. El trabajo queda en el estado que dicen sus slices (con plan, en curso; sin plan, nuevo) |
| Sin asignado que no sea ronin | Sin responsable y un bloqueo `missing_responsible` (solo si está abierto) |
| `ronin:attempts-N`, `ronin:runner-<id>` del issue | `attempts`, `runner_id`, solo al traer el trabajo (desde B2c son del modelo) |
| `ronin:attempts-N` de un PR (los intentos de `fix-review`, `fix-e2e` y de esperar el retarget de su base) | `attempts` del cambio, solo al traerlo |
| Cada slice de `## Slices` | Una tarea en su orden: tildada o con el PR mergeado, `merged`; con el PR abierto, `in_review`; si no, `pending` |
| El PR de una slice (el del checklist o, si todavía no lo anotó, el de la rama `ronin/<issue>/slice-N`) | Un cambio del trabajo, con su PR en `external_refs` (`kind` `change`), y la tarea apunta a él. `ronin:auto-merge` → `auto_merge` |
| Un PR de spec (rama `ronin/<issue>/spec`, o con labels de estado y el comentario «Started: tracked in …» de ronin) | Un cambio que apunta al trabajo, sin tarea |
| El linkback de Linear en el issue, o `Fixes`/`Part of` en un PR de slice | Otra referencia del trabajo (`kind` `work`), por la conexión de Linear |

`in_review` es: queda al menos una tarea sin mergear, y todas las que quedan tienen su PR abierto y fuera de borrador. Cada fila que la pasada crea o cambia escribe un evento (`source` `import`: `work.imported`, `work.state_changed`, `task.imported`, `block.opened`, `block.resolved`…), así que una pasada sin nada nuevo no escribe nada.

**Las diferencias.** Antes de actualizar el modelo, cada cosa en que difiere de GitHub se anota como un evento `import.diff`, con `payload` `{ repo, what, ref, class, expected, found, detail }`: `expected` es lo que dice GitHub y `found` lo que tenía el modelo. `what` dice qué: `work.missing`, `work.state`, `work.fields`, `work.blocks`, `work.linear`, `change.missing`, `change.fields`, `change.blocks`, y lo que el modelo no sabe decir: `label.unknown`, `labels.conflict` (dos estados a la vez), `pr.not_found`, `request.not_found`, `spec_pr.no_work`, `linear.taken`. `class` es:

- **`drift`:** GitHub (o el motivo de un bloqueo en `repo_state`) se movió desde la pasada anterior. Mientras solo la importación escribe el modelo, es lo esperado: el modelo se pone al día.
- **`mismatch`:** GitHub no se movió y el modelo dice otra cosa, o el modelo no sabe decir lo que dice GitHub. Esto es lo que hay que mirar.

La primera pasada no compara (no había modelo): solo anota los `mismatch`.

Se leen con `pnpm model:import --repo … --dry-run` (las de ahora) o en la base:

```sql
select at, payload->>'what', payload->>'ref', payload->'expected', payload->'found', payload->>'detail'
from events where kind = 'import.diff' and payload->>'class' = 'mismatch' order by at desc;
```

**Coinciden desde.** Cada proyecto guarda en `sync_cursors` (la conexión de GitHub, `scope` `model-import:<repo>`) cuándo leyó GitHub la última pasada, que es lo que separa un `drift` de un `mismatch`, cuándo fue el último `mismatch` y desde cuándo no hay ninguno (`matchingSince`). Va ahí y no en los ajustes porque es el cursor de una lectura de un proyecto, como los de la conciliación de §7. `pnpm model:import --repo … --status` lo dice: «Coinciden desde …». El paso 2 empieza cuando lleva una semana.

**Lo que no hace.** No borra trabajos: un issue al que le sacan `ronin`, o que sale de la ventana de días, queda en el modelo como estaba. No enlaza órdenes y corridas con trabajos.
2. **Doble escritura:** ronin decide con su modelo y sigue escribiendo los labels y el checklist como hoy. Quien mira GitHub no nota nada, y se vuelve atrás apagando la marca. **La primera mitad está hecha** (`"model": { "write": true }`, `domains/model/double-write.ts`): el tick todavía decide con los labels, pero cada decisión que escribe en GitHub también la escribe el núcleo en el modelo, en el momento. El label de estado mueve el trabajo (en curso pasa a en revisión cuando toda tarea que falta tiene su cambio abierto y fuera de borrador, `settleProgress`); el plan y la siembra crean las tareas; el PR de una slice crea su cambio (con su borrador y su head, que dice la integración de código) y pone la tarea en revisión; un merge mergea el cambio y la tarea; también los intentos (los del issue y los de cada PR), el runner que lo tiene y el bloqueo de `ronin:blocked` (motivo `labeled`, como lo escribe la importación), que el tablero resuelve al destrabar con quién lo hizo. Cuando el trabajo espera la cuota de su agente, o una corrida se la corta, también abre el bloqueo `quota_exhausted`, que solo está en el modelo y se resuelve solo cuando vuelve la cuota. Un movimiento que la máquina de estados no deja se anota como `model.mismatch` en vez de moverse, y un error nunca frena al tick. Un issue que el modelo todavía no tiene trae antes una pasada de la importación de su repo, una vez por proceso. La importación sigue comparando cada hora: es el control.

   **La segunda mitad, que el planificador decida con el modelo, empieza en sombra** (`"decide": "shadow"`, que pide `write`; `domains/planner/`). El planificador tiene cuatro partes:
   - **Ponerse al día** con lo que pasó afuera: un cambio mergeado o cerrado, su head nuevo. En sombra lo hace la doble escritura; la foto ya toma un cambio que GitHub dice mergeado como fuera del stack, con su tarea mergeada.
   - **Leer una foto del trabajo** (`snapshot.ts`): del modelo, el trabajo, sus tareas y sus cambios abiertos con sus intentos. De la integración de código, la base, el borrador, los checks y las reviews de cada cambio (`getChange`). Del estado propio de ronin, los contadores de checks pendientes, las firmas de falla y la review interna.
   - **Decidir** (`decide.ts`): una función pura que devuelve las acciones, con los mismos casos y en el mismo orden que `processIssue` y `processSlicePr`.
   - **Ejecutarlas.**

   En sombra solo lee y decide. El tick sigue actuando, y cada paso que da se observa en las mismas palabras (`apps/api/tick/planner-shadow.ts`). Al final de la pasada por un issue, si difieren se anota un evento `planner.diff` en el trabajo, con `expected` (lo que hizo el tick), `found` (lo que habría hecho el planificador) y la foto. No se compara una pasada que atendió menciones o comandos escritos en GitHub en un PR, que el planificador no ve, ni una que cortó un error. Sin órdenes por comentario (paso 4), una pasada con pedidos del tablero se compara hasta ahí: en qué PRs contestarlos. Por qué fallan los checks (los logs de los jobs y su firma) se lee solo cuando decidir lo necesita. 

   **Con `decide: true` decide y ejecuta el planificador** (`domains/planner/execute.ts`, `planIssue` en el tick); el camino viejo de issues del tick deja ese proyecto. La pasada por un issue en curso:
   1. Se pone al día: las slices mergeadas, los PRs del stack anotados en el checklist y en el modelo y, con órdenes por comentario, sus menciones y comandos, que atiende el tick. Sin ellas (paso 4), lo que se pidió desde el tablero en un PR lo decide el planificador: la foto trae cuántos pedidos esperan en cada cambio (`requests`) y, con cuota, decidir es contestarlos (`answer`, de abajo para arriba) y nada más, porque la corrida puede subir código. Después de contestarlos vuelve a leer la foto y decide el resto en la misma pasada, como el tick relee el PR. A una mención en GitHub solo le llega su respuesta (`answerPrMentions`).
   2. Lee la foto y decide.
   3. Ejecuta con la misma contabilidad del tick: lo que cuenta una espera, el intento (y la falla) que se cuentan antes de `fix-review` o `fix-e2e` y se devuelven si la cuota los cortó, el contador de checks pendientes que se limpia cuando terminan, y el bloqueo `quota_exhausted` de una espera por la cuota.

   Cada efecto es la misma escritura que hace hoy el tick (el label de estado, el checklist, los intentos, el aviso de bloqueo con su motivo), así que GitHub se ve igual y el modelo lo sigue anotando la doble escritura. Que los labels salgan del modelo por el outbox, como reflejo, es el paso 3.

   Hasta entonces, el planificador sigue estas reglas:
   - Toma los issues que tienen `ronin:in-progress`, como el tick, y no mira los bloqueos del modelo (con `reflect`, los toma del modelo: ver el paso 3). Destrabar a mano sacando `ronin:blocked` deja abierto el bloqueo `labeled` en el modelo hasta la importación siguiente; destrabar desde el tablero lo resuelve en el momento.
   - Un issue que se cerró afuera lo sigue terminando `finishClosedIssues`.
3. **Los labels como reflejo:** la integración de GitHub Issues refleja el estado con los labels, configurable (`GithubIssues.reflectState`, §10). Un proyecto con Linear deja de usar los issues de GitHub para el tracking. El plan, en cuatro PRs con la marca `"model": { "reflect": true }`, está en [#501](https://github.com/Oskr814/ronin/issues/501#issuecomment-6871172398). **El primero está hecho:** el reflejo lleva también el bloqueo (`{ state, blocked }`), que en GitHub es `ronin:blocked` en lugar del label del estado, como hoy, y la integración dice si un issue se ve bloqueado.

   **El segundo, los labels desde el modelo** (`domains/model/reflect.ts`): con `reflect`, cada escritura de la doble escritura anota, en su misma transacción, un `issues.reflectState` del trabajo en el outbox, si su estado o su bloqueo cambiaron desde el último anotado. El bloqueo que se refleja es el de `ronin:blocked` (`labeled`, `REFLECTED_BLOCK_REASONS`): ni el de la cuota ni el de un trabajo sin responsable, que GitHub nunca mostró. El tick (`setState`) y *Destrabar* del tablero escriben solo el modelo; si no pudo escribirse (un error, un trabajo que el modelo no tiene), ponen los labels como antes. *Done* cierra el issue por su reflejo. La importación de cada hora sigue comparando, pero ya no escribe el estado de un trabajo ni su `labeled` desde los labels (`follow`), porque un reflejo todavía en el outbox desharía lo que decidió el modelo. 

   **El tercero, ponerse al día y tomar los trabajos del modelo** (`domains/model/ingest.ts`). En cada pasada, antes de decidir, el tick lee lo que cambió en los issues con `changedSince` de la conexión de issues del repo y su cursor en `sync_cursors` (`ingest:<repo>`). Lo que ronin mismo escribió también vuelve: un cambio es de una persona solo si el tracker difiere del último reflejo que salió y no hay otro esperando en el outbox, que gana (§6).
   - **`ronin:blocked` a mano:** sacarlo resuelve el bloqueo `labeled`, y el reflejo vuelve a poner el label del estado; ponerlo lo abre. Después del paso 4 se sigue pudiendo destrabar desde GitHub: mover un label es el estado del issue, que cambia una persona, no una orden.
   - **Un issue cerrado afuera mientras está en curso** abre un bloqueo `closed_outside`, que no se refleja y saca al trabajo de las pasadas. `finishClosedIssues` lo termina como siempre, desde el modelo: cuando no le queda un PR abierto, pasa a *done*, o a descartado si se cerró como *not planned*, y su reflejo pone los labels. Reabierto antes, sigue.
   - **Los trabajos que toma el planificador** salen del modelo (`workingIssues`): en curso o en revisión, sin un bloqueo abierto que lo frene. No frenan el de la cuota, que el planificador espera solo, ni el de un trabajo sin responsable, que nadie atiende hasta S4. Los labels de cada issue (`ronin:issue-fix`, `ronin:stack-prs`) se siguen leyendo de GitHub, con una sola lista de los issues con `ronin`.

   **El cuarto, destrabar escrituras desde el tablero** (`domains/model/stuck-writes.ts`). Con escrituras de verdad en el outbox puede quedar un `write_failed` o un `write_expired`, y el trabajo deja de atenderse hasta que una persona decida. La ficha de un issue o de su PR los trae en el detalle (`stuckWrites`: qué escritura y su error) y muestra la franja *No salió a GitHub* en cualquier pestaña, con *Reintentar* y *Descartar*. Son acciones directas: quedan como comando a nombre de la persona y llaman a `unblockWrites` con ella, para las del issue y las de su PR.
4. **Sin órdenes por comentario:** el tablero ya tiene todas las acciones. Se deja de leer `@ronin-agent` en comentarios y menciones, con un aviso en el repo antes. Las reviews de personas se siguen atendiendo. **Está hecho**, por proyecto con `"model": { "commentOrders": false }` (`commentOrders()` en `domains/commands/mentions.ts`, que necesita la base): `findUnprocessedMentions` y `findUnprocessedIssueMentions`, por donde pasan todas las órdenes por comentario (las de un PR de ronin, de un spec, de un PR de una persona, de un issue y los comandos rápidos de un evento), devuelven solo lo que se pidió desde el tablero. Cada mención nueva recibe una respuesta, una vez, que dice que eso se pide desde el tablero y enlaza la ficha (`renderMovedReply`): ese es el aviso. El pie de los PRs deja la tabla de comandos. Siguen las reviews que piden cambios, los comentarios en las fichas de un PR de exploración (son su revisión, y su flujo los lee aparte) y `ronin:blocked` a mano (paso 3). Con `decide: true`, lo que se pide desde el tablero en un PR lo contesta el planificador (paso 2), así que ya no queda nada del tick viejo en la pasada por un issue. **En modo personal ya era así** ([#503](https://github.com/Oskr814/ronin/issues/503), `commentOrders()` en `domains/commands/mentions.ts`): la cuenta es la del dev, y quien lo menciona le estaría dando una orden a ronin. Lo que se pide desde el tablero (la tabla `commands`) sigue igual. Un issue se *delega* desde el tablero: entra al modelo como `ready` y el tick lo arranca (`discoverDelegatedIssues`).
5. **De `ronin-agent` a la GitHub App:** con ronin reconociéndose por sus tablas y no por el login (§5), es cambiar el perfil de credencial de `service_account` a `app`. Se instala la App, los PRs nuevos salen como `ronin[bot]`, el login del tablero pasa a la App, y al final se retiran la OAuth App y la cuenta `ronin-agent` con su token. Los PRs abiertos por `ronin-agent` se terminan con la cuenta vieja o se reabren con la App, según cuántos queden.
   **Desde el plan B, paso B2a** (#501, 16 de noviembre), el planificador es el único camino: se borraron el camino viejo del tick (`processIssue`, `processSlicePr`), la sombra (`planner-shadow.ts`, `domains/planner/shadow.ts`, `planner.diff`) y las marcas `write`, `decide` e `import`. Con la base, cada repo se importa, escribe el modelo y decide con el planificador; sin la base, ronin no toma issues. **B2b:** los issues en curso salen del modelo (`workingWorks`, en `domains/model/ingest.ts`), sin cruzarlos con la etiqueta `ronin`. Cada uno se lee por el contrato de issues (`get`): uno cerrado en el tracker no se trabaja, y su título y su descripción quedan al día en el trabajo. Lo que el tick leía en las etiquetas sale del trabajo (`trackingIssueOf`): si es un issue directo (todo origen que no es un spec), sus intentos y si sus slices se apilan. **B2c:** los efectos escriben el modelo, y solo el modelo (`domains/model/writes.ts`, `ModelWrites`): el estado, el bloqueo y su destrabe, las tareas del checklist, el cambio de cada slice, los intentos (del trabajo y de cada cambio), el runner que tiene el trabajo y la espera de la cuota. Cada escritura anota en su transacción el reflejo del trabajo en el outbox, en todas las instalaciones: la marca `reflect` ya no existe, y los labels de estado, `ronin:blocked` y el cierre del issue salen del modelo. Ronin ya no pone `ronin:attempts-N` ni `ronin:runner-<id>`: dos runners se reparten los trabajos con `works.runner_id` (`claim`, `release`), y las métricas toman los intentos de un PR del modelo. Una escritura que falla hace fallar el paso, que se reintenta: ya no hay labels de respaldo ni `model.mismatch`, y un movimiento que la máquina de estados no permite es un error. Un trabajo que el modelo todavía no tiene (el issue que el tick acaba de crear para un spec) trae una importación del repo, una vez por trabajo. La importación de cada hora ya no copia ni compara lo que el modelo decide de un trabajo que ya tiene (su estado, su `ronin:blocked`, sus intentos y su runner, y los intentos de sus cambios): sigue trayendo lo nuevo y lo que una persona cambia en GitHub. **B3:** las tareas viven en el modelo. El plan las deja con la acción `tasks.set` (ya no edita la descripción del issue), y un issue directo arranca con su única tarea (`ModelWrites.planTasks` y `seedTask`). El tick lee las slices del modelo (`ModelWrites.slices`): cuál sigue, su PR, cuáles se mergearon y el cierre. Cada escritura que cambia las tareas encola en el outbox `issues.reflectTasks` (`reflectWorkTasks`, en `reflect.ts`), solo si el tracker de la conexión las muestra (`capabilities.tasks`). GitHub Issues las muestra como el checklist de la descripción (`github/checklist.ts`): reemplaza las líneas `Slice N` que haya, o las pone bajo `## Slices`, o agrega esa sección al final, y deja igual el resto de la descripción. Una edición a mano del checklist se pisa en el reflejo siguiente. La importación toma las tareas del checklist solo para un trabajo que trae por primera vez; las de un trabajo que ya tiene son del modelo, y ya no anota `work.tasks`. La plantilla del issue de un spec deja la sección `## Slices` vacía, sin las líneas de ejemplo, que la importación tomaba como tareas. **B4:** el PR de una tarea se abre por el contrato de código. La acción `pr.create` de `implement-slice` y `fix-issue` pasa por `ModelWrites.openChange`: busca la conexión de código del workspace del trabajo (la del trabajo, si el workspace no tiene una), le pide a la integración de issues la línea que ata el cambio al trabajo (`changeReference`: `Closes #N` o `Parte de #N` en GitHub Issues, `Fixes ENG-12` o `Part of ENG-12` en Linear) y abre el cambio con `openChange`, con esa línea arriba y el marcador `<!-- ronin:work -->`. Lo anota en el modelo en el momento: el cambio, con su referencia en la conexión de código, y la tarea en revisión. El agente ya no escribe la referencia: `pr.create` rechaza cualquier palabra de cierre en su descripción, y `pr.update-body` exige que la primera línea de ronin quede igual. **B7b:** el PR de un spec (`write-spec`) también se abre por el contrato de código, como el cambio del trabajo que no es de ninguna tarea (`ModelWrites.openWorkChange`), con la línea que solo lo enlaza (`changeReference` con `closes: false`: `Parte de #N`). Al pedir el `/spec`, el issue entra al modelo con origen `spec` si no estaba (`adoptRepoIssue`, en `domains/model/tracker-work.ts`), cuando los issues del workspace son de GitHub Issues. Si no puede (sin base, con otro tracker), el PR se abre con `gh`, como antes. Sigue asignado a ronin, que es como el tick lo encuentra al aprobarse. **B7c:** `/spec` también sobre un trabajo de otro tracker. Desde el tablero, un issue del equipo de Linear se pide como spec (`specTrackerIssue`, `POST /api/tracker/:workspace/spec`): su trabajo entra al modelo con origen `spec`, sin delegar, y el pedido queda como un comando del trabajo (`commands.work_id`, migración 0034: un comando es de un número del repositorio o de un trabajo). El tick lo toma (`findWorkSpecs`, `processSpec`). `write-spec` recibe el issue (`TaskIssue`): uno de otro tracker le llega en el prompt con sus últimos comentarios, lo que comenta va por el modelo y su pull request se abre por `openWorkChange`, en la rama `ronin/<clave>/spec`. `revise-spec` reconoce esa rama (`specIdFromBranch`). Al aprobarse, el arranque busca el trabajo del pull request en el modelo (`trackSpec`, `ModelWrites.workOfChange`), deja los enlaces al spec en su issue con `updateBody` (`addSpecLinks`) y corre el plan sobre ese trabajo (la tarea `plan` también recibe un `TaskIssue`).
6. **Quitar la doble escritura:** se borran el camino de issues del tick viejo, `DoubleWrite`, `model.mismatch`, la sombra y las marcas `write`, `decide` y `reflect`. **Está hecho** con el plan B (B2a y B2c, arriba). La importación queda para sumar un repo que ya tiene issues y traer lo que cambia una persona.

## 9. Lo que el diseño tiene que respetar de seguridad

Se revisó contra el modelo de amenazas ([`SECURITY-MODEL.md`](SECURITY-MODEL.md), #513). Los requisitos que salieron de esa revisión y que tocan huecos abiertos se guardan aparte hasta que se construyan, como cuenta ese documento; los demás van acá:

- Las credenciales de cada integración se guardan cifradas y con el alcance mínimo de su rol.
- El agente pide acciones (`ronin-act`) y ronin las ejecuta con la credencial: nunca le da el token.
- Todo texto que viene de una integración (issues, comentarios, pedidos, notas) se marca como externo antes de llegar a un prompt.
- Sin órdenes por comentario (§8, paso 4), un texto de GitHub ya no puede pedirle nada a ronin: solo puede ser contenido de un trabajo.
- Cada escritura queda en `events`, con quién la pidió y con qué credencial salió.
- Las credenciales de un agente personal no salen de la máquina de su dueño, y la instalación local no recibe las del workspace: pide las escrituras al servidor, como el agente las pide a ronin.
- ronin decide qué es suyo por sus tablas, no por el autor ni por la firma visible: un texto que imita la firma no se vuelve de ronin.

## 10. Pruebas de contrato

Cada rol tiene una integración falsa en memoria que cumple el contrato. Los tests del núcleo corren contra las falsas: delegar, planear, abrir PRs, recibir una review, mergear, cerrar en el tracker. Cada integración real pasa una batería de tests del contrato con respuestas grabadas de su API, y la misma batería corre contra la falsa, así las dos no se separan. Esto reemplaza el entorno de prueba de punta a punta que se descartó en #507.

La prueba de que el contrato sirve es la segunda integración de un rol: sumar JIRA después de Linear tiene que ser escribir su adaptador y pasar la batería, sin tocar el núcleo. Lo que JIRA pide de distinto (transiciones, ADF, `accountId`) ya está en el contrato como capacidades; si al hacerlo hace falta cambiar el núcleo, es un defecto del contrato y se corrige ahí.

**Las falsas y la batería ya existen** (S2), en [`src/platform/integrations/`](../src/platform/integrations/):

- **`fakes/`:** una falsa en memoria por rol (`FakeIssues`, `FakeCode`, `FakeAgent`, `FakeNotify`), con un reloj que el test mueve (`FakeClock`), sus capacidades y su actor como opciones (un tracker que no muestra tareas o las muestra como checklist, con las transiciones de JIRA, escribiendo con el token del dev), un `world` para hacer de las personas y del resto del mundo (crear, mover, cerrar o asignar un issue; un push; un check; aprobar o pedir cambios; mergear o cerrar a mano; acabar la cuota de un agente o guionar sus corridas) y `failures.failNext(operación, error)` para que la próxima llamada falle con un `IntegrationError`.
- **`contract-tests/`:** la batería de cada rol (`describeIssuesContract`, `describeCodeContract`, `describeAgentContract`, `describeNotifyContract`). Habla solo con el contrato y con un *harness*: la integración, un `world` chico con lo que la batería necesita preparar o mirar (crear un trabajo, hacer un push, contar comentarios, que la próxima respuesta sea un límite de la API) y unos datos (una persona, una referencia que no existe). Cubre los cursores, las escrituras idempotentes, que las operaciones opcionales coincidan con las capacidades, los errores tipados (`not_found`, `no_transition`, `rate_limited` con `resetAt`, `quota_exhausted`, `unsupported`), el merge solo como persona y el actor.
- **`fakes/*.test.ts`:** corren la batería contra las falsas, con varias configuraciones por rol, sin base ni Docker.

**GitHub, el primer adaptador real** (S3, paso 1), vive en [`src/platform/integrations/github/`](../src/platform/integrations/github/):

- **`client.ts`:** `GithubClient`, un cliente REST y GraphQL con el token y la URL base explícitos (sin `activeRepo()`, sin la configuración de ronin y sin el CLI de `gh`), con timeout y paginación por `Link`. Toda falla sale como `IntegrationError`: 404 → `not_found`; 409 y 405 (no se puede mergear) → `conflict`; 422 → `invalid`, salvo «ya existe» → `conflict`; 401 → `unauthorized`; 403 → `forbidden`, salvo los límites; el límite primario, el secundario, un 429 y el `RATE_LIMITED` de GraphQL (que llega con un 200) → `rate_limited` con `resetAt`; 5xx, red y timeout → `transient`; en GraphQL, `NOT_FOUND` → `not_found`, `FORBIDDEN` → `forbidden` y el resto → `invalid`. `onRateLimit` recibe el límite de cada respuesta, para el registro de cuotas.
- **`simulator/`:** un GitHub simulado con estado, servido por HTTP de verdad en un puerto libre (`startGithubSimulator`): usuarios con sus tokens, repos con ramas, issues y PRs, comentarios, reviews, estados, check runs, reglas de la base, auto-merge, el límite de la API (con `GET /rate_limit`, que no gasta) y fallas inyectadas (`failNext`, `rateLimitNext`). Responde los endpoints de REST que usan los adaptadores con los nombres de campo de la API real, y en GraphQL solo un puñado de operaciones por nombre (están listadas en `graphql.ts`), sin un motor general. Es solo para tests: queda fuera de `tsconfig.build.json`.
- **`code.ts`:** `GithubCode`, el rol de código. Un cambio es un PR, con la referencia `owner/repo#N`; un comentario es el id de GitHub, y uno en una línea `review-comment:<id>`. La clave de idempotencia de un comentario va al final del cuerpo en un marcador oculto (`<!-- ronin:key=… -->`, con la clave codificada para que no pueda cerrarlo), y antes de comentar se busca. `openChange` busca primero un PR abierto de la rama, y si otro lo abre entre medio devuelve ese. Los checks son los estados y los check runs del head; las reviews, la última de cada persona, con el commit sobre el que se dejó; `reviewDecision`, lo que GitHub decide con ellas según las reglas de la base (`null` si la base no pide reviews). `changedSince` lee la lista de issues con `since`, de la más vieja a la más nueva (la de PRs no tiene `since`), y trae cada PR por GraphQL: el cursor guarda el último `updated_at` y una huella de lo que devolvió en ese segundo, así lo que cambia otra vez en el mismo segundo vuelve y lo que no, no. `merge` y `setAutoMerge` van con el token de la persona (`clientFor`), y con la cuenta de la conexión, si es distinta de una persona, dicen `forbidden` sin llamar a GitHub; con `personal` el dev mergea con la suya. `quota()` son las llamadas a la API que le quedan al token de la conexión, sea de quien sea: el cliente guarda la última lectura de cada límite (REST y GraphQL) y cuenta el más lleno, y antes de la primera respuesta pregunta `GET /rate_limit`, que no gasta. Los minutos de Actions no son de la conexión sino de un repo, así que siguen por repo en el registro de cuotas.
- **`issues.ts`:** `GithubIssues`, el rol de issues. Una conexión cubre **todos los issues de sus repos** (`repos`, una lista de `owner/repo`), tengan `ronin` o no; los PRs comparten la numeración y la lista de issues, y quedan afuera (son del rol de código), aunque igual mueven el cursor. Un trabajo es `owner/repo#N`, que es también su clave, y el número de un PR dice `not_found`; un comentario es el id de GitHub, con el mismo marcador oculto que en `GithubCode`. `stateName` es `open` o `closed`; `closedReason` sale de `state_reason` (`not_planned` y `duplicate` → `not_planned`; `completed`, o cerrado sin motivo, → `completed`); el asignado es el primero de `assignees`. `changedSince` lee repo por repo como `GithubCode`, y el cursor guarda dónde quedó cada uno. `assign` reemplaza a los asignados por la persona (por su login: sin login dice `invalid`, y también si GitHub no la puede asignar en el repo) y con `null` los saca. No tiene subtareas, estados propios, transiciones ni propuestas; los webhooks se configuran.

  `reflectTasks` muestra las tareas como el checklist de slices de la descripción (`checklist.ts`): reemplaza las líneas que había, o las pone bajo `## Slices`, o agrega la sección al final, y no escribe nada si ya está así. El PR de una tarea va como `#N`, o con su clave si es de otro repo.

  `reflectState` refleja el estado de ronin con labels y abriendo o cerrando el issue, con un mapeo por conexión (`states`). Lee el issue y escribe solo la diferencia: suma los labels que faltan (sumar un label que el repo no tiene lo crea), saca uno por uno los del mapeo que no van y deja los demás (los de las personas). Cierra después de los labels y reabre antes, así un issue nunca queda cerrado con el label de un estado abierto, que el tick de hoy leería como terminado. El mapeo por defecto reproduce los labels de hoy:

  | Estado | Labels | Issue |
  |---|---|---|
  | `new` | `ronin` | abierto |
  | `ready` | `ronin`, `ronin:ready` | abierto |
  | `in_progress` | `ronin`, `ronin:in-progress` | abierto |
  | `in_review` | `ronin`, `ronin:in-progress` | abierto |
  | `done` | `ronin`, `ronin:done` | cerrado, `completed` |
  | `discarded` | `ronin` | cerrado, `not_planned` |

  Un bloqueo no es un estado (§3), pero en GitHub se ve como hoy: un trabajo abierto y bloqueado lleva los labels del bloqueo en lugar de los de su estado (`blockedLabels`, por defecto `ronin` y `ronin:blocked`, así que `ronin:blocked` reemplaza a `ronin:in-progress`), y cuando se resuelve vuelven los de su estado. Uno cerrado lleva los de su estado: un bloqueo no lo reabre. Son parte del mapeo, así que nunca se tocan los de las personas. Un issue con todos ellos se lee como bloqueado (`blocked`), los haya puesto ronin o una persona. En la conexión, el mapeo va en `config.issues.states` y `config.issues.blockedLabels`.
- **El registro** (§4, `src/platform/integrations/registry/`) arma `GithubIssues`, `GithubCode` y `ClaudeAgent` desde la fila de la conexión. Sus tests corren contra el simulado, con las filas en memoria, y contra Postgres para leer las filas, los repos de los proyectos y el token de la sesión de una persona.
- **`shared.ts`:** lo que comparten los dos roles: el marcador, comentar una vez por clave y la lectura de la lista de issues con su posición.

Los adaptadores de GitHub (código e issues) corren la batería contra el simulado. Las grabaciones de la API real llegan más adelante en este mismo paso, para comprobar que las respuestas del simulado siguen teniendo la forma de las reales.

**Linear, el segundo adaptador de issues** (el plan del 16 de noviembre en #501, PR 2), vive en [`src/platform/integrations/linear/`](../src/platform/integrations/linear/):

- **`LinearIssues`** cubre los issues de un equipo. La referencia de un trabajo es el id del issue, y su clave, el identificador (`ENG-12`). El estado de ronin mueve el de Linear por el tipo de estado: en curso va a *started*, en revisión al estado *started* con «review» en el nombre si el equipo tiene uno, hecho a *completed* y descartado a *canceled*. Un bloqueo es una etiqueta del equipo (`ronin:blocked`), que se crea la primera vez y no mueve el estado. La clave de un comentario va en un comentario HTML escondido, como en GitHub: Linear lo guarda tal cual. `changedSince` lee por `updatedAt`, de a páginas, y el cursor guarda el último momento leído y los issues de ese momento. Sin subtareas, transiciones, webhooks ni propuestas, por ahora.
- **`LinearClient`** manda cada operación con su nombre y traduce los errores al contrato: el límite de pedidos (429, `RATELIMITED`) es `rate_limited` con el reset de `x-ratelimit-requests-reset`; «Entity not found», `not_found`; una key que no sirve, `unauthorized`; un 5xx o la red, `transient`.
- **`LinearSimulator`**, un Linear en memoria que responde esas operaciones por nombre, sin parsear GraphQL. Contra él corre la batería de issues (`issues.test.ts`).
- **`issues.live.test.ts`** corre contra un Linear de verdad, solo con `LINEAR_TOY_API_KEY`, la key de un workspace de prueba (nunca la de un producto). Crea un issue, lo mueve, lo bloquea, lo comenta, lo asigna y lo borra. El CI no tiene la key, así que lo salta.

Elegir Linear para los issues de un workspace, y que el registro arme este adaptador con el equipo del workspace, llega con delegar desde Linear (PR 3).

**Claude, el adaptador del agente** (S3, paso 2), vive en [`src/platform/integrations/claude/`](../src/platform/integrations/claude/):

- **`process.ts`:** una corrida de `claude -p` de punta a punta, con todo explícito (el comando, la cuenta, el entorno, el timeout) y sin la configuración de ronin ni el repo activo: los argumentos (`claudeArgs`), el entorno (`claudeEnv`: sin `NODE_ENV` ni `ANTHROPIC_API_KEY`, y sellado deja solo `AGENT_ENV_KEYS`), la configuración de la cuenta (`withClaudeConfig`: como root, el directorio de la cuenta; como el usuario de un agente, uno propio de la corrida con el token de la cuenta) y la lectura del stream (los pasos, el uso de la cuenta, el límite). Termina en un resultado (`succeeded`, `timed_out`, `limit` con su reset, `failed` con lo último que dijo claude), no en un error. Lo usa solo el agente.
- **`agent.ts`:** `ClaudeAgent`, que cumple `AgentIntegration` con la cuenta y su `claudeConfigDir` de la conexión. Antes de correr mira la cuota de la cuenta en el registro (`quota_exhausted` con el reset); una corrida que el límite corta a la mitad dice lo mismo. Sin el token de la cuenta para correr como el usuario de un agente, `unauthorized`; sin `claude` instalado, `unsupported`. `quota()` dice si se agotó y cuánto usó la ventana más llena en la última medición.
- **El contrato del agente** suma campos opcionales a la tarea: `model`, `effort`, `tools: 'none'` (una llamada al modelo sin herramientas), `subagentsFile`, `mcpConfigFile`, `pluginDir`, `label`, y `onStep` / `onStats` para el registro de la corrida. Al workspace, `env`, `runAs` (el usuario de la corrida) y `onSpawn`. Un agente que no tiene algo de eso corre sin eso. El resultado trae `error` cuando la corrida falló.
- **Las tareas de ronin corren por el contrato** (S3, paso 3): `runAgentTask` le pasa la tarea y el workspace al agente del repo (`platform/agents/repo-agent.ts`: la cuenta de su `claudeConfigDir`, o la de ronin), y traduce lo que vuelve a lo que sus llamadores ya conocen: la salida, `AgentQuotaError` para `quota_exhausted` (antes de arrancar o a la mitad) y `AgentTimeoutError` para `timed_out`. Toda corrida va sellada. El agente se arma desde el repo y no desde las conexiones del workspace, porque el tick no necesita el modelo para correr agentes; cuando los trabajos se asignen a un agente desde ronin (S4), sale del registro.
- **`simulator/`:** un `claude` falso, un script que imprime el stream-json que dice un archivo del worktree y anota sus argumentos y parte de su entorno, y las formas del stream (`fixtures.ts`), con la del límite como la imprimió claude en corridas reales. La batería `describeAgentContract` corre contra el adaptador con él. Queda fuera de `tsconfig.build.json`.

**Sumar un adaptador** es implementar la interfaz de su rol y escribir su harness: un `*.test.ts` que llama a `describe…Contract('linear', makeHarness)`, donde el `world` prepara el estado reproduciendo respuestas grabadas de su API en vez de llamar a la falsa. La grabación y la reproducción de las respuestas de una API real no están todavía: llegan con el primer adaptador real, en S3.

## 11. Decisiones tomadas (26 oct)

- **El principio cambia:** ronin es la máquina de estados; la base es irremplazable y los respaldos, obligatorios (programados, probados y, con servidor, fuera de la máquina).
- **Órdenes solo desde ronin** (la app, el tablero, la API). Ni comandos ni menciones en comentarios de GitHub: simplifica y achica la superficie de prompt injection. Las reviews de personas en GitHub sí se atienden, como estado del PR.
- **Identidad en GitHub: una GitHub App** con servidor, el token del dev sin servidor. Se retiran `ronin-agent` y la OAuth App.
- **El trabajo se delega desde ronin.**
- **Linear refleja el estado** moviendo el suyo, con un mapeo configurable.
- **Un trabajo cerrado en la integración de issues con su PR abierto** se descarta y se avisa; ronin nunca cierra un PR por su cuenta.
- **Postgres en todos lados.** El modo sin servidor usa Postgres en Docker (decidido en S3, [#503](https://github.com/Oskr814/ronin/issues/503)): PGlite es una conexión dentro de un proceso, y en ronin el tick, los handlers y los workers son procesos aparte; juntarlos sobre esa conexión entrelaza sus transacciones, y los locks de la cola y del outbox dejan de proteger. PGlite puede volver con la app nativa (#500), si corre en un solo proceso.
- **El primer conjunto:** Linear (issues) + GitHub (código) + Claude (agente).

Del 27 oct, revisando el diseño con JIRA en mente:

- **Claude es una integración** (rol agente), del primer conjunto con Linear y GitHub.
- **JIRA va justo después de Linear**, y sumarlo no puede tocar el núcleo (§10).
- **ronin no es un usuario.** Un trabajo se delega a ronin con un responsable, que es una persona; en el tracker el asignado es esa persona.
- **Los usuarios son de ronin**, con sus cuentas enlazadas en cada integración (`users`, `identity_accounts`).
- **El actor es un perfil de credencial** (`app`, `service_account`, `personal`) de cada integración, y el núcleo no depende de cuál es.
- **ronin reconoce lo suyo por sus tablas y marcadores**, nunca por el autor; con un actor que no lo distingue, firma lo que escribe.
- **ronin ve el tracker aunque no lo trabaje:** una bandeja de elementos del tracker de solo lectura, desde donde se delega.
- **Integración y conexión se separan:** una integración puede tener N conexiones, y las referencias externas llevan la conexión.
- **Workspaces, como en Linear:** una fuente de issues, una de código y N agentes. Ver issues de otra fuente es otro workspace.
- **Agentes del workspace y personales:** los del workspace los configura un admin en el servidor y los usan los miembros que su acceso diga; los personales viven en la instalación local de su dueño, solo corren lo que esa persona decide y no se prestan.
- **Un trabajo se termina con el agente con que empezó**, salvo que su responsable lo pase a un agente del workspace. Sin respaldo automático entre agentes.

## 12. Lo que queda para después

- **El orden de la implementación.** La propuesta: el modelo y la importación (§8, paso 1) sin integraciones nuevas; las falsas y los tests de contrato; GitHub y Claude detrás de su contrato (GitHub con doble escritura; Claude con lo que hoy hace el runner: `claude -p`, el plugin y las cuotas de #508); Linear con OAuth; después la GitHub App y el fin de las órdenes por comentario; JIRA enseguida, como prueba del contrato (§10).
- **La instalación local en un workspace del servidor:** cómo se enlaza (la persona entra con su usuario y la autoriza), cómo toma sus tareas sin abrir puertos (sale ella hacia el servidor, como el polling de §7), qué recibe para trabajar (el repo, la tarea y acciones por `ronin-act`, nunca las credenciales del workspace) y cuánto espera una tarea con la máquina apagada antes de volverse un bloqueo. Para que una corrida no se corte, la instalación local puede tener un ajuste opcional, «No suspender mientras corre algo», que pide al sistema no suspender por inactividad solo mientras haya una corrida en curso (`caffeinate -i` en macOS, `systemd-inhibit --what=idle:sleep` en Linux, `SetThreadExecutionState` en Windows). No evita la suspensión que pide la persona, como cerrar la tapa. Se diseña con el modo personal (#503).
- **Delegar desde el tracker.** Las órdenes salen de ronin (§11), pero en un equipo que vive en JIRA salir del tracker para delegar es fricción. Un campo estructurado (asignar a la app, un label, un estado) no es texto libre, así que podría entrar como *propuesta* que el núcleo acepta según la configuración del proyecto, sin abrir la puerta a órdenes por comentario. Falta decidir si se hace y con qué campo.
- **Un estado movido a mano en el tracker:** si lo que hace por defecto (§6) se puede cambiar por proyecto para que pause el trabajo en vez de revertirse.
- **JIRA:** Cloud (OAuth 2.0 3LO) y Data Center (token personal) son credenciales distintas para el mismo rol; los comentarios van en ADF, así que el adaptador convierte de markdown; la clave del issue va en la rama y en el título del PR para que JIRA muestre el PR en su panel de desarrollo.
- **GitLab, Codex y Slack:** cada uno cuando haya quien lo use, sobre el mismo contrato.
