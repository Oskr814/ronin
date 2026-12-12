# Diseño

## Problema

El flujo actual para implementar un spec es esencialmente manual más allá de la generación de código:

1. El spec se crea y depura a mano (bien que sea manual — requiere criterio humano).
2. La implementación se hace "one-shot": un agente ejecuta el spec completo en una sola sesión, produciendo PRs de +100 archivos y +1000 líneas — imposibles de revisar bien.
3. Cualquier corrección de diseño/estándar detectada en review vuelve a requerir iteración manual.
4. La parte visual (Claude Design → implementación) es la más difícil de monitorear y garantizar.
5. Si se agotaba la cuota de Claude, el trabajo se detenía hasta reanudar manualmente. Hoy espera solo y se retoma cuando vuelve la cuota (§15.6.1).

## Principios de diseño

- **Nunca una sesión continua.** Cada unidad de trabajo (plan, slice, fix de review) corre en una sesión de Claude nueva, para no degradar la ventana de contexto. La continuidad entre sesiones no vive en la memoria del agente, vive en estado externo verificable.
- **GitHub como máquina de estados.** No se construye una base de datos propia para trackear progreso. El estado real de un spec es el estado de su issue/PRs en GitHub. Esto hace que "reanudar tras un corte de cuota" no sea un caso especial — es simplemente la siguiente vuelta del loop leyendo el mismo estado. Este principio cambia con [#501](https://github.com/Oskr814/ronin/issues/501): ronin pasa a ser la máquina de estados y GitHub, un reflejo (ver [`INTEGRATIONS.md`](INTEGRATIONS.md)). Hasta que se implemente, este documento cuenta el sistema como funciona hoy.
- **Autonomía en el descubrimiento, no en el criterio de merge.** El agente decide solo cómo trocear un spec, pero **un PR de slice no se mergea sin la aprobación de un humano**. Por defecto sale con `ronin:auto-merge` (§13), así que esa aprobación, con el CI en verde, es la que lo mergea. Sin el label (si alguien lo saca, o en un repo con `autoMerge: false`) lo mergea el humano, cuando le conviene, y ronin se entera en el tick siguiente. Fuera de las slices hay dos casos más: el PR del spec, que se mergea al aprobarlo (el de `/spec`) o al marcarlo _ready for review_ (el de una persona), porque es documentación (§1), y el PR de exploración, al aprobarlo (§11.7). Las dos últimas pasan por `mergePullRequest`, que lanza sin approval explícito. Este gate no es negociable.
- **La revisión humana se mantiene, pero en PRs pequeños.** El review sigue siendo manual (técnica de stacked PRs), la mejora es que cada PR sea revisable en minutos, no horas.

## Arquitectura

Hacia dónde va la arquitectura del sistema (Postgres, cola de trabajos, Docker, API y frontend, y la proyección de runners) está en [`ARCHITECTURE.md`](ARCHITECTURE.md). Este documento sigue contando cada feature tal como está hoy.

### 1. Descubrimiento de specs

El spec es un **PR contra el repo del producto** (ej. `contoso`), con el archivo `.md` en `docs/ronin/specs/` — sin frontmatter, un doc markdown normal, igual que los specs ya existentes en el repo.

Flujo:

1. **El PR.** Hay dos orígenes:
   - **Una persona** escribe el spec, abre el PR **en draft** y lo asigna a la cuenta de ronin (`RONIN_GITHUB_LOGIN`) con el picker de Assignees de GitHub. Mientras está en draft, el agente no lo implementa: puede seguir iterando el contenido sin que nada arranque.
   - **ronin** lo escribe en la conversación del spec, pedida desde el tablero (§1.0, #772; antes, con `/spec`, que ahora solo responde con el enlace al tablero), en la rama `ronin/<issue>/spec`, y abre el PR draft asignado a su cuenta cuando el equipo lo pide. También se conversa en el PR (§1.1). Desde #501 (B7c), también desde un issue de otro tracker, pedido en el tablero: la rama lleva su clave (`ronin/eng-12/spec`), el PR es el cambio de su trabajo en el modelo y, al arrancar, los enlaces del spec van al final de ese issue (`trackSpec` en `apps/api/tick/steps/specs.ts`).
2. **La señal.** El spec de una persona arranca cuando lo marca **ready for review**. El de `/spec`, cuando una persona lo **aprueba** (_Aprobar_ en el tablero, 15.15, o _Approve_ en GitHub): con un solo archivo, el draft era un paso más sin nada que revisar en el medio. Un `/spec` viejo que siga en draft también arranca al aprobarlo. Si una persona lo mergea a mano sin aprobarlo, arranca igual (#772): el tick mira los PRs de las conversaciones de spec abiertas (`handMergedSpecPr`), y `sweepSpecs` no cierra la conversación hasta que su PR tiene un label de estado. El merge (`pull_request` `closed`) también corre el flujo `assign`. Ningún comentario reemplaza estas señales. El evento `pull_request_review` corre el flujo `assign`, así que arranca en el momento.
3. **El arranque.** El runner detecta el PR (abierto, asignado a su cuenta, con su señal y sin un label de estado `ronin:in-progress`/`done`/`blocked` — `specPrsToStart` en `github/spec-prs.ts`), lo marca `ronin:in-progress` antes de cualquier otra cosa, lo saca de draft si hace falta y lo mergea (sin el gate de approval que aplica a PRs de implementación — es documentación, no código de producto). Después:
   - **El de `/spec`** sigue en **el issue de donde salió** (`adoptSpecOrigin` en `apps/api/tick/steps/specs.ts`): su descripción queda como la escribió la persona, con una sección `## Spec` con los enlaces al final, y lleva `ronin`. El plan deja las tareas en el modelo (`tasks.set`), y ronin agrega al final de la descripción la sección `## Slices` con su checklist, sin tocar el resto. Al ser el mismo issue, conserva su proyecto de Linear, y en un pedido del portal la persona se entera de que está resuelto recién cuando se cierra, con la última slice.
   - **El de una persona** abre un work nuevo, `[spec] <título>`, con la plantilla, en el tracker del workspace (`createTrackerWork`, con la clave `spec:pr-<n>`), y ronin escribe el checklist de las tareas del plan bajo su `## Slices`.

   Los dos quedan en el modelo al arrancar (#838): el issue de un `/spec` se adopta como el work del spec (`adoptRepoIssue`), y el de una persona se crea ahí. Ninguno espera al import para existir.

   Cuando se mergea la última slice, el issue pasa a `done` y después se cierra como _completed_ (en ese orden: cerrado mientras sigue `in-progress`, lo tomaría `finishClosedIssues`). Lo hace la corrida del webhook del merge (`pull_request.closed`), antes de leer el tracker (`finishMergedWorks`): si ya no le queda una tarea por mergear, el trabajo pasa a `done` aunque el tracker ya haya cerrado el issue (Linear lo cierra por el `Fixes ENG-12` unos segundos después del merge), y lo que el tracker tiene que mostrar sale en ese momento, sin esperar la próxima pasada del outbox. Antes, ese issue cerrado afuera esperaba el barrido del tick siguiente.

Por qué asignación manual y no descubrimiento automático: nada arranca hasta que un humano asigna el PR y lo saca de draft (o aprueba el de `/spec`), así que ronin nunca toma un spec a medio escribir ni uno que nadie le pidió. Lo que la asignación no resuelve es el caso de dos PRs que describen lo mismo: se procesan como dos specs distintos, y eso es un problema de proceso humano, no una condición de carrera en el código (§9).

**Variante: issues delegados.** Cualquier issue ya existente en el repo del producto se le delega a ronin desde el tablero (_Delegar a ronin_, `delegateIssue`): entra al modelo si no está (`adoptRepoIssue`) y su trabajo pasa a `ready`. Lo que ronin abre para sí (el hallazgo de una exploración, un issue que una review pide aparte) queda delegado igual (`delegateRepoIssue`). Desde #838, asignar un issue a la cuenta de ronin en GitHub no lo pasa: nada lo trae al modelo. Sin paso de draft/ready (un issue de GitHub no tiene estado draft) y sin requerir ningún label en particular. A diferencia de un spec, no se crea un issue de tracking espejo — el issue pasa a ser directamente la unidad de tracking, con una sola tarea, escrita en el modelo (`seedTask`), para que el resto del motor (merge gate, ciclos `fix-e2e`) lo trate igual que la tracking issue de un spec (ver `discoverDelegatedIssues` y `agentTaskFor` en `apps/api/tick/steps/assign.ts`, que distinguen esta ruta de la de specs por la label interna `ronin:issue-fix`, no por algo puesto por un humano).

Como ya no hay una label humana curando qué issues son "chicos y accionables",
el propio agente (tarea `fix-issue`, ver `domains/develop/slices/prompts.ts`) juzga la claridad del
issue como parte de la misma corrida: si no tiene contexto suficiente para
actuar sin adivinar, comenta en el issue pidiendo lo que falta y termina su
respuesta con la línea `RONIN_STATUS: needs-info` en vez de abrir un PR
(`RONIN_STATUS: done` si sí lo abrió). El supervisor lee ese marcador
(`needsMoreInfo` en `apps/api/tick/steps/assign.ts`) y marca el issue `ronin:blocked` cuando el
agente se abstuvo — sin esto, el issue quedaría reintentándose sin límite en
cada tick. Ver
[`docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md`](superpowers/specs/2026-07-28-bug-issue-intake-design.md)
(diseño original, desde entonces generalizado de "solo bugs" a cualquier issue asignado).

#### 1.0 La conversación del spec (#772, `domains/spec/`)

_Pedir un spec_ en el tablero abre una conversación con ronin en la pestaña Issue, sin un número fijo de vueltas, mientras escribe el spec. El equipo decide cuándo abrir el PR, y termina al mergearlo.

- **Modelo:** `spec_sessions` (una abierta por issue, por `repo` e `issue`, la clave de su rama) y `spec_messages` (del equipo: en cola, tomado, dicho al agente en medio de una respuesta, respondido; de ronin: respondiendo, respondida, fallida, aviso). 0051 agrega el estado del PR (`requested`, `opening`, `open`) y la cabeza de la rama como ronin la subió.
- **Proceso:** `worker.ts`, un trabajo del runner, lanza `daemon.ts` como proceso de aplicación (`APP_PROCESS_ENV`, que el drain del runner no espera) y termina (#931). El daemon responde los turnos mientras haya mensajes en cola con un proceso del agente que retoma su sesión con `--resume` y sigue abierto entre turnos (el motor de conversación, `platform/agents/conversation/`: `TurnAgent` con `idleMs` y `serveTurns` con `lingerMs`, los dos de 10 minutos); pasado ese tiempo sin mensajes, el agente y el daemon terminan, y el próximo mensaje encola otro trabajo. Un mensaje que llega mientras el agente responde se le escribe por stdin (`tell`, `--input-format stream-json`): Claude lo recibe pegado al resultado de la herramienta siguiente. Cada mensaje del equipo va entre marcas con una clave que cambia con cada proceso del agente (`team-key.ts`), que el primer turno del proceso le da: sin ella, el modelo trata el mensaje del medio como una inyección. El mensaje queda `told` y pasa a respondido cuando llega un resultado de herramienta después (`onHeard`); si la respuesta termina sin leerlo, Claude abre otra respuesta para él, y la conversación la toma con `follow`. El texto de la respuesta llega mientras se escribe (`--include-partial-messages`, `live-text.ts`): se publica por el bus como `spec-text` en trozos y se guarda cada 2 s. `POST /api/spec/<id>/interrupt` detiene la respuesta en curso: queda lo que llevaba escrito y un aviso de quién la detuvo. El agente corre con `Read`, `Glob`, `Grep`, `Edit`, `Write` y la skill `write-spec`, en un clon de un usuario propio, en la rama `ronin/<issue>/spec`. La rama sale de la base del repositorio aunque ya exista en GitHub, que puede traer un spec anterior del issue (uno detenido, el `/spec` de antes); su primer push la reemplaza. Solo una sesión que ya la subió la toma de GitHub (`startRef` en `branch.ts`). Toma como un turno todos los mensajes en cola. Lo que el agente escribe fuera de `docs/ronin/specs/<fecha>-<tema>/` se descarta y se le dice en el turno siguiente. La API escribe el mensaje y avisa por el bus (`pg_notify`), y el proceso lo escucha, con un sondeo de 15 s por si se pierde un aviso. Al terminar, o si el runner se reinicia (lo que respondía vuelve a la cola), la sesión queda `idle`, con su checkout y la configuración de Claude guardada. El próximo mensaje lanza otro que la retoma con `--resume`. El paso `sweeps` del tick retoma lo que espera cuota y una sesión cuyo proceso se fue.
- **La conversación** (#841, #964): `ui/components/conversation/`, la de toda conversación con ronin en el tablero y el portal, con el estilo de un agente web. `Message` es el mensaje tal como se ve (de ronin o de una persona, su estado, sus pasos y sus archivos). `Conversation` es la página: una columna de unos 760 px (en el issue, el pedido o la reunión, alineada con lo de arriba), sus mensajes y la caja fija al pie; con `start`, una conversación nueva, la caja centrada bajo un título y las sugerencias debajo (para #957). `Thread` y `MessageView` dibujan los mensajes: las respuestas de ronin sin globo ni avatar, a 15 px, con sus pasos colapsados (`Steps`, «3 pasos»); mientras responde, solo el paso en curso con su tiempo (`Working`, que cada conversación puede decir con sus frases); los de una persona en un globo a la derecha, con quién y cuándo debajo; los del equipo a la persona que pidió (`Message.team`, #353), en un globo a la izquierda con su nombre. Cada conversación pone lo suyo debajo (lo que cambió el spec, las respuestas sugeridas). `Card` es lo que ronin propone (un prototipo, una acción, una pregunta): redondeada, con sus botones al pie. `Composer` es la caja: redondeada, crece hasta unas diez líneas y recién ahí hace scroll, lleva dentro como píldoras (`pills`) lo que la conversación necesita elegir y un botón redondo que envía o, mientras ronin responde y no hay nada escrito, es **Detener** (`onStop`); Ctrl+Enter en el tablero y Enter en el portal. El CSS va en `app.css` y en `portal.css`, con las mismas reglas. Lo usan el spec, la pestaña _Conversación_ de un pedido en el tablero (con la caja del equipo, #353), la conversación de una reunión y la de un pedido en el portal. La caja del portal sigue siendo la suya, porque achica y sube imágenes y cambia según el estado del pedido, pero con el mismo aspecto. Quedan fuera los comentarios sobre el código, en Archivos y en la review (`.dthread`): son entre personas, como en GitHub. El compañero de un PR (#898) y el chat de la preview (#752) todavía no lo usan: el primero vive en Archivos y el segundo es otra aplicación, en un iframe sobre la preview.
- **Cada respuesta** termina con un bloque `<!-- ronin:turn {…} -->`: las respuestas sugeridas (una recomendada) y las secciones que cambió. El borrador (el diff contra la base) queda en la sesión, para _Archivos · borrador_.
- **El tracker:** solo los hitos (`milestones.ts`), por el modelo y la cola de escrituras, sin mover el trabajo (`reflectWork` con un estado mostrado): al pedirlo, _In Progress_, asignado a ronin y un comentario con el enlace; con el PR, _In Review_ y las decisiones; detenido, el estado del trabajo otra vez, sin asignar. En un pedido grande del portal, _Ahora_ ofrece _Pedir un spec_ y _No hacerlo_, que también lo detiene.
- **El PR:** pedirlo lo marca `requested`. El proceso corre otro agente, de solo lectura y sin la conversación, que lee el spec como quien lo va a implementar (`reader.ts`). Después, un turno revisa la cobertura requisito ↔ PR y lo que encontró esa lectura, y dice en el bloque `ready` y el título. El PR se abre aunque no esté listo: lo que pide una decisión queda en las preguntas abiertas (van en la descripción), y la respuesta nombra cuáles conviene cerrar antes del merge, porque la conversación sigue hasta entonces. Solo un turno que no responde (sin cuota, una falla) deja el pedido sin abrir. Es la única revisión (#931): mientras se conversa no corre ninguna, para que ninguna respuesta la espere. Un pedido con el spec igual al de la última revisión que pasó (el árbol de la carpeta) abre sin volver a revisar (`conversation/pull-request.ts`). La lectura reporta solo lo que el equipo tiene que decidir y los errores del spec, no el detalle que decide quien implementa, y recibe las respuestas de las revisiones anteriores (los mensajes cuyo primer paso es `CHECK_STEP`) para no volver a abrir lo que quedó en _Decisiones_: sin eso, cada lectura encontraba una capa más y el spec no convergía. Después hace el commit, el push (como el de un agente: un bundle del usuario del clon, con lease) y abre el PR draft como el cambio del trabajo, asignado a ronin, con las _Decisiones_ en la descripción y la imagen del mockup.
- **Con el PR abierto,** cada respuesta que cambia el spec es un commit nuevo. Antes de cada turno, el checkout toma lo que hay en GitHub, con el lock del issue. El paso `sweeps` cierra la sesión cuando el PR se mergea o se cierra, y su proceso o un worker borran el checkout, el usuario, la configuración y los adjuntos.
- **Prototipos (#931, `prototypes.ts`, `prototyper.ts`):** cuando alguien pide ver cómo quedaría, el agente del spec no dibuja: escribe `"prototype": {"instruction"}` en el bloque del turno (con `"of": N` para cambiar uno que ya existe), y la conversación lo pide (una fila en `spec_prototypes`, migración 0053; 0069 le suma `version` y `html`). Lo escribe un agente propio del proceso del spec, `SpecPrototyper`: un `TurnAgent` del nivel rápido (`spec-prototype`), con la skill `spec-prototype`, que sigue abierto mientras se usa. Trabaja en el mismo checkout: lee el `DESIGN.md` de la carpeta de la aplicación (o el de la raíz; sin él, su CSS, y la conversación lo avisa una vez) y escribe `assets/prototipo-N.html` en la carpeta del spec, sin levantar la aplicación. Lo que escribe fuera de la carpeta del spec se restaura. Cada vez que sale, la fila guarda el HTML y sube la versión; un cambio que no sale deja la versión anterior, con el error. Hay uno a la vez por spec, y un proceso que arranca retoma los que quedaron en camino. El tablero lo muestra en un iframe sin scripts (`GET /api/spec/<id>/prototypes/<n>/html`, con `Content-Security-Policy: sandbox`), en escritorio o teléfono. El agente del spec se entera en su turno siguiente (`takeUntold`), y puede enlazarlo en una sección _Prototipo_ de `spec.md`; la descripción del PR nombra el archivo del último. Los prototipos de antes (#801: la aplicación levantada con el motor del portal, las capturas y el diff en la rama de evidencia) se siguen viendo con sus pares, y `GET /api/spec/<id>/prototypes/<n>/patch` sigue sirviendo su diff.
- **Ajustar en vivo un prototipo (#931, `prototype-asks.ts`, `apps/api/dashboard/spec-live.ts`):** `GET /api/spec/<id>/prototypes/<n>/live` sirve el HTML del prototipo en el origen del tablero con el `loader.js` del chat de la preview en vivo (`src/apps/live`), que el tablero sirve en `/__ronin/` como el proxy de una preview. La página no corre scripts propios: la CSP solo deja el del loader, por su nonce, y no alcanza nada de afuera. El chat lee y pide en `…/live/state`, `…/live/events` (SSE) y `…/live/ask`. Cada pedido es una fila en `spec_prototype_asks` (migración 0070) y un aviso en el bus; el proceso del spec lo pasa al `SpecPrototyper`, que los hace en orden, después de los prototipos que pidió la conversación, como versiones nuevas. Cada versión deja en la conversación un aviso, que crece mientras los ajustes sean de la misma persona y sigan al final (`noticeAtEnd`), y el agente del spec los lee en su turno siguiente (`takeUntoldAsks`). Un pedido con el proceso terminado lo vuelve a levantar (`wake`).
- **El formato:** una carpeta con `spec.md` (requisitos R1…, _Decisiones_), `design.md` (los PRs con `Cubre: R…`) y `assets/` (solo los adjuntos que el spec cita; nunca un mockup). `primarySpecPath` elige `spec.md`. `plan-slices` toma los PRs de `design.md` como slices, con sus requisitos en el título. `implement` escribe `Cubre:` en el PR de la slice, y `review-pr` revisa esos requisitos. Los specs de un archivo se siguen leyendo igual.

#### 1.1 Ajustar un spec en su PR (#831)

Con el PR de un spec de ronin abierto, _Ajustar_ en el tablero (15.15) es un mensaje más de la conversación del spec, a nombre de quien lo pide (`toSpec` en `apps/api/dashboard/items/decision.ts`). Los comentarios pendientes de Archivos van en el mismo mensaje, cada uno con su archivo y su línea, y la revisión pendiente se descarta en GitHub. La conversación contesta en el tablero y, si cambia el spec, lo sube en un commit nuevo. Un spec sin conversación abierta (uno de antes de #772) no se puede ajustar así. Una mención en el PR de GitHub no hace nada.

### 2. Mapeo a GitHub

- 1 spec → 1 issue de tracking, con sus tareas (las slices del plan) en el modelo, que el issue muestra como checklist.
- 1 slice → 1 PR. Por default **secuencial**: la siguiente slice recién arranca cuando no queda ningún PR abierto del issue (la anterior ya mergeó). Con el label `ronin:stack-prs` en el issue de tracking, **apilado**: cada PR se abre con `--base` el branch de la slice anterior, sin esperar a que mergee — ver [`docs/superpowers/specs/2026-07-28-stacked-prs-design.md`](superpowers/specs/2026-07-28-stacked-prs-design.md) para el rationale completo.
- **Linear (#101):** si el issue de tracking tiene el comentario de Linear (`<!-- linear-linkback -->`, de su bot), el supervisor agrega a la descripción de cada PR de slice `Part of ENG-n`, o `Fixes ENG-n` en la última slice, sobre la chuleta de comandos (`platform/linear/linear.ts`, en `processSlicePr`). Así Linear muestra los PRs en su issue y las automatizaciones del equipo lo mueven de estado. No necesita API key; un issue sin ese comentario no se toca. El tablero muestra `ENG-n ↗` junto a _GitHub ↗_ en la ficha. Con API key de Linear, además: proyecto y ciclo en el tablero (§15.13) y **prioridad por ciclo**: en el tick (no en los eventos), los issues del ciclo actual del equipo van primero en la cola de jobs (`cycleFirst` en `apps/api/tick/steps/issues.ts`), así que si no alcanzan los lugares (las tareas por repo de Ajustes → General) los toman antes; cada grupo en su orden de siempre. Si Linear falla, el orden queda como estaba.
- **Proyecto de los issues que abre ronin (#101, `platform/linear/linear-assign.ts`).** El issue se crea en GitHub como siempre y la asignación queda pendiente en el estado local (`linearPending`). Cada tick la aplica cuando la sincronización ya creó el issue en Linear, y la descarta si no aparece en un día.
  - **Desde la exploración** (las fichas aprobadas y "Pedir un issue aparte"): al proyecto de la app, que se configura en la configuración del repo (`"linear": { …, "explorationProject": { "backoffice": "<nombre o id>" } }`).
  - **El issue de tracking de un spec:** el proyecto del issue del que salió el spec (la rama del PR es `ronin/<issue>/spec`).
  - En los dos casos, solo si el issue todavía no tiene proyecto en Linear. Un error se reintenta hasta 5 veces.
- Estado inferido de GitHub, no de memoria del agente:
  - branch existe → spec empezado
  - PR abierto → slice en curso (con `ronin:stack-prs`, pueden ser varios PRs de un mismo issue abiertos a la vez, cada uno una slice apilada sobre la anterior; sin el label, a lo sumo uno)
  - comentarios sin resolver → ciclo de fix
  - PR **approved** y en verde → espera a que un humano lo mergee; al tick siguiente ronin marca la slice como mergeada (`syncMergedSlices`), mueve a su base los PRs apilados encima y, si era la última, pasa el issue a `done`
  - issue **cerrado** con `in-progress` → el tick (`finishClosedIssues`) anota las slices que se mergearon y lo pasa a `done`, aunque le queden slices sin mergear (lo cerró una persona a mano), salvo que una de ellas tenga su PR abierto: entonces espera a ese PR. Un issue `done` que se reabre no se retoma solo
  - Sin `ronin:stack-prs`: la siguiente slice recién arranca cuando el stack queda vacío. Con `ronin:stack-prs`: un PR abierto (aunque no esté mergeado) ya dispara la siguiente slice apilada encima. ronin no rebasea ningún PR contra `main`: si hace falta ponerlo al día, lo hace el humano que mergea (p. ej. con "Update branch" de GitHub). Solo vigila que el PR de menor índice apunte a `main` después del retarget

### 2.1 Template del issue de tracking

El body sale de [`templates/tracking-issue.md`](../templates/tracking-issue.md): un link al spec, la sección `## Slices` y una sección de bloqueo que solo se llena cuando aplica. El checklist de slices (una línea por slice, con el PR asociado apenas se abre) lo escribe ronin desde las tareas del modelo, por el outbox (#501, B3): es su reflejo, y una edición a mano se pisa en el siguiente.

El estado en sí **no se infiere parseando el body** — vive en labels, que son consultables directamente vía `gh issue list --label`:

- `ronin` — marca el issue como gestionado por el agente (para poder filtrar sin ambigüedad entre issues del repo).
- `ronin:ready | ronin:in-progress | ronin:blocked | ronin:done` — estado actual, mutuamente excluyente. Desde #501 (plan B, B2c) es el reflejo del estado del trabajo en el modelo, que el outbox escribe (`issues.reflectState`). El PR del spec usa los mismos labels mientras se procesa (§1), y esos los pone el supervisor (`setPrState`).
- `ronin:stack-prs` — opt-in, la pone un humano a mano en el issue de tracking: habilita el modo apilado (§2) para ese issue. Sin ella, el default es secuencial.
- `ronin:issue-fix` — la pone el supervisor en un issue delegado (§1, variante), para distinguirlo del issue de tracking de un spec.
- `ronin:runner-<RUNNER_ID>` y `ronin:attempts-N` — el claim de un runner y el contador de intentos, hasta B2c. Hoy los dos viven en el modelo (`works.runner_id`, `works.attempts`, `changes.attempts`), y un issue o PR que todavía los tiene los conserva sin que nadie los lea.
- `ronin:auto-merge` — en un PR: mergearlo apenas esté aprobado y en verde (§13). Lo pone ronin en sus PRs de slice, `/auto-merge` o un humano a mano.
- `ronin:propuesta` / `ronin:idea` — en los issues que abre la exploración (§11).

El body queda como contexto legible para el humano (qué slice va, qué PR corresponde, por qué está bloqueado); las labels son lo que el supervisor realmente lee para decidir la próxima acción.

### 3. Supervisor (homelab, cron)

`pnpm tick` corre y termina — no es un proceso long-running. La recurrencia la da **cron** (no un loop en tmux, que era la idea original): `scripts/setup-cron.sh <minutos>` instala una entrada de crontab que invoca el tick cada N minutos.

En producción (y en el cron) lo que se ejecuta es el build compilado en `dist/` vía `pnpm start`, generado por un paso explícito `pnpm build` — nunca se reconstruye solo, así que hay que correrlo antes de instalar el cron y de nuevo después de cada cambio de código. `pnpm tick` (que corre el código fuente directo con `tsx`, sin compilar) queda para desarrollo local y dry runs. Ver [`docs/superpowers/specs/2026-07-28-build-step-design.md`](superpowers/specs/2026-07-28-build-step-design.md) para el rationale completo.

En cada tick:

1. Escanea los specs asignados a la cuenta de ronin y los issues delegados (§1) → mergea el spec, crea el issue de tracking (o, en un `/spec`, toma el issue de donde salió) y corre el plan; un issue delegado pasa a ser su propio issue de tracking.
2. Barre lo que vive fuera de un issue: issues cerrados con todas sus slices mergeadas, previews de PRs cerrados o vencidas (§12) y PRs con `ronin:auto-merge` listos para mergear (§13).
3. Escanea issues abiertos `in-progress` → decide la próxima acción según el estado real del PR/CI/reviews (implementar siguiente slice, resolver comentarios de review, arreglar e2e, registrar las slices que un humano mergeó).
4. Junta el resto del trabajo: reviews de PRs de humanos y menciones en ellos, `/spike` y `/spec` en issues sin asignar, las entradas de Novedades (§18.6), el PR de exploración y la exploración nocturna (§11.8).
5. Cada acción es una invocación de Claude no interactiva, aislada en su propio worktree, que termina al completar la unidad de trabajo — así nunca se acumula contexto entre tareas.
6. Manejo de cuota (#508): antes de lanzar un agente se pregunta al registro de cuotas (§15.6.1) si la cuenta del repo tiene cuota. Si no, la tarea no arranca, no gasta un intento y espera hasta el reset. Si la cuota se acaba a mitad de una corrida (`AgentQuotaError`, `platform/agents/errors.ts`), pasa lo mismo. Nunca bloquea en GitHub, y no hay respaldo automático: la tarea espera (§19.12). Con el modelo propio, el trabajo queda con un bloqueo `quota_exhausted` que se resuelve solo (§15.6.1).
7. Bloqueo real (spec ambiguo, e2e fallando tras N intentos, feedback que no converge — ver `docs/BLOCKING.md`) → notificación por email, el loop deja ese issue en paz hasta recibir input humano.

**Un tick a la vez por host**: como un tick puede tardar (una invocación de `claude -p` puede llegar a su tope de 30 minutos), el wrapper que genera `setup-cron.sh` usa `flock` para que un disparo del cron mientras el anterior sigue corriendo no arranque otro tick en paralelo: deja una marca `.tick.pending` y el tick en curso, al terminar, corre otro. Los eventos de GitHub no pasan por acá: cada uno tiene su propio handler, que corre a la par del tick (§14). Esto es independiente del claim entre runners distintos (§9), que protege contra _otro host_.

Concurrencia entre issues: el trabajo de todos los flujos (issues, reviews externas, spikes, Novedades, exploración) corre en un solo pool de hasta `concurrency` tareas a la vez por repo (su campo en la configuración del repo, o las tareas por repo de Ajustes → General, 3 por defecto), de las cuales a lo sumo 2 son reviews externas. Cada repo es su propia cola: el tick procesa todos los repos de ronin a la vez, y un repo con mucho asignado nunca deja esperando a otro (entre hosts, ver §9). _Dentro_ de un mismo issue, el default es secuencial (una slice a la vez, se espera a que mergee para arrancar la siguiente); con el label `ronin:stack-prs` (§2.1) pueden estar en vuelo varias slices/PRs a la vez, cada una apilada sobre la anterior, sin esperar a que una mergee para arrancar la siguiente. Ver [`docs/superpowers/specs/2026-07-28-stacked-prs-design.md`](superpowers/specs/2026-07-28-stacked-prs-design.md) para el rationale completo. Specs independientes sí pueden correr en paralelo en worktrees separados.

Convención de branches: `ronin/<issue>/slice-<n>` — así el supervisor encuentra el PR de la slice en curso de un issue por prefijo de branch, sin mantener un mapeo aparte. El `<issue>` sale de la clave del trabajo (#501, plan B, `branchIdOf` en `domains/model/stack.ts`): en GitHub Issues es el número del issue, como siempre, y en otro tracker su clave en minúsculas (`ENG-12` → `ronin/eng-12/slice-1`).

**Setup**: `pnpm cron:setup [minutos] [días_retención]` (default 5 min / 14 días) instala el cron; `pnpm cron:remove` lo saca. El script resuelve el `PATH` real de una shell de login (cron no fuentea `.bashrc`/`.profile`, así que `node`/`pnpm` instalados vía nvm u otro manager no estarían en el `PATH` mínimo de cron) y lo hornea en un wrapper generado (`scripts/run-tick.sh`, no versionado — específico de cada máquina).

**Logs**: `logs/tick-YYYY-MM-DD.log`, un archivo por día — la "rotación" es simplemente escribir a un path nuevo cuando cambia la fecha, sin `logrotate` ni dependencias externas. El wrapper poda archivos más viejos que el retention configurado en cada corrida. Cada línea lleva timestamp ISO (`src/platform/logger.ts`, usado en vez de `console.log` suelto) — incluye el output completo de cada invocación de `claude -p` (antes se descartaba entero; era la única pieza de "qué hizo el agente" que no quedaba en ningún lado, ni en logs ni en GitHub).

### 3.1 Implementación (`src/`)

Scaffold en TypeScript. `src/` tiene las apps y tres capas, con las dependencias en una sola dirección (`apps` → `domains` → `platform`); el detalle y las reglas están en `docs/ARCHITECTURE.md`, «Estructura del código»:

| Carpeta           | Qué tiene                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/`       | el servidor (`main.ts`): los dos listeners, el login y los estáticos (`http/`), el montaje de las rutas de cada dominio (`routes.ts`), la cola de trabajos (`jobs/`), el tick (`tick/`, el orquestador) los webhooks (`webhooks/`, con el dispatcher de eventos y el handler por evento, §14) y lo que lee el tablero (`dashboard/`: la lista y las fichas en `items/`, el seguimiento en `follows/`, las corridas, el SSE y las rutas que cruzan el tablero con un dominio) |
| `apps/dashboard/` | el tablero, en React: el marco (`src/shell/`) y sus páginas (`src/pages/`), con `public/` (el HTML, el CSS y las fuentes) tal cual (§15)                                                                                                                                                                                                                                                                                                                                     |
| `apps/portal/`    | el portal de pedidos, en React (§16)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `domains/`        | un dominio por carpeta: `review` (§4), `develop` (issues → PRs apilados, auto-merge, conflictos, spikes, autonomía y lo que se pide en un issue desde el tablero), `runtime` (levantar la app del producto y la rama de evidencia, §11.2, §11.5), `previews` (§12), `explorations` (§11), `portal`, `meetings`, `deploys` (con Novedades), `metrics`, `workspaces` (Ajustes), `access`                                                                                       |
| `platform/`       | lo compartido por todos: `config/`, `github/`, `linear/`, `git/` (worktrees), `claude/` (`claude -p`, cuentas y uso), `agents/` (cómo corre una tarea de agente, `agent-task.ts`, las reglas que comparten los prompts, `prompts.ts`, y el registro de corridas), `state/` (estado local, claim), `locks/`, `workers/` (el lanzador de workers), `notify/`, `db/`, los logs y las mediciones                                                                                 |

**Imports:** dentro de una carpeta se importa el archivo directo (`./flow.js`); entre features, por el barrel de la carpeta (`../review/index.js`), que reexporta todo lo que no es entrada. `platform/` no tiene barrels y se importa por archivo (`../../platform/config/config.js`): `config.ts` falla al cargar si faltan env vars, y módulos como `apps/api/webhooks/events.ts` tienen que poder cargarse sin ellas. Los workers (`*-worker.ts`, `*/worker.ts`), el handler por evento (`apps/api/webhooks/handler.ts`) y el servidor (`apps/api/main.ts`) son procesos aparte: no van en los barrels y se lanzan por su ruta relativa a `src/` (`launchWorker('domains/previews/worker', …)`). Los tests importan y mockean el archivo concreto, no el barrel.

Los módulos del núcleo (en `platform/` salvo que se indique otra carpeta); los de cada feature se describen en su sección:

- `config/config.ts` — env vars y límites de reintento; los labels, en `config/labels.ts` (`config.ts` los reexporta)
- `github/github.ts` — índice que reexporta, por tema, los módulos hermanos (`gh-call.ts`, `issues.ts`, `labels.ts`, `checks.ts`, `snapshot.ts`, `discussion.ts`, `pr-files.ts`, `pulls.ts`, `spec-prs.ts`, `comments.ts`, `reviews.ts`, `releases.ts`, #798): wrappers sobre `gh` CLI (execFile con argv array, nunca shell string; `gh api`, con `fetch` desde #370, ver `gh-api.ts`) para issues/PRs/labels/merge/body/contador de intentos. El gate de approval está _en código_, no solo documentado: `mergePullRequest` (en `pulls.ts`, que usan el PR de exploración y el auto-merge) lanza si `reviewDecision !== 'APPROVED'`
- `platform/integrations/github/checklist.ts` — el formato del checklist de slices del body del issue: cómo lo escribe `GithubIssues.reflectTasks` desde las tareas del modelo, y cómo se leía antes de que las tareas vivieran en el modelo. Desde #501 (B3) la fuente de verdad de "qué slice sigue" son las tareas del modelo (`tasks`)
- `domains/spec/spec-content.ts` — lee el contenido de un spec ya mergeado vía `git show origin/main:<path>` (nunca toca el working directory del checkout principal, así que no importa qué branch tenga el humano checked-out ahí)
- `notify/notifier.ts` — el notificador de bloqueos (nodemailer + Gmail SMTP)
- `logger.ts` — formato `[ISO_TIMESTAMP] LEVEL mensaje`, usado en vez de `console.log` suelto (ver `logs/tick-YYYY-MM-DD.log`, §3)
- `git/worktree.ts` — crea/reutiliza un git worktree desechable por branch de tarea, y los borra cuando su PR ya no está abierto (`sweepOrphanedWorktrees`)
- `agents/repo-agent.ts`, `integrations/claude/` e `integrations/codex/` — el agente de un repo (el agente por defecto de su workspace: una cuenta de Claude o de Codex, #921; sin base, la de Claude de ronin) detrás del contrato del agente (`ClaudeAgent`, `CodexAgent`). `ClaudeAgent` invoca `claude -p` con `--permission-mode bypassPermissions` y `CodexAgent`, `codex exec --dangerously-bypass-approvals-and-sandbox` (`docs/INTEGRATIONS.md` §4), con un entorno sellado (§7.3) y `GH_TOKEN` de la cuenta `ronin` (así los `gh` que el propio Claude headless corra también quedan a nombre de esa cuenta: el token de lectura de la App cuando lo hay)
- `actions/` — las acciones que un agente le pide a ronin, validadas y ejecutadas con su token (§7.3)
- `agents/agent-task.ts` — corre una tarea de agente ya armada: su checkout (un worktree de su branch, un checkout que ya existe, la cabeza de un PR ajeno por SHA o la branch de un humano, separada), `claude -p` con el modelo y el esfuerzo de su tipo, el registro de la corrida, las métricas y la limpieza. No sabe de ningún tipo de tarea: cada feature arma los suyos en su `prompts.ts` (`slices/`: `plan`, `implement-slice`, `fix-issue`, `fix-e2e`, `revise-spec`; `review/`: la review de PRs ajenos y lo que responde a comentarios; `commands/`, `exploration/`, `portal/`, `preview/` y `updates/`, los de sus comandos y flujos), en inglés (ver §8)
- `agents/prompts.ts` — lo que comparten los prompts: el cercado del texto que escribe la gente, las menciones con su hilo, la convención de commits y el recordatorio de las agent-notes, que llevan las tareas que cambian código para que el agente deje constancia de aprendizajes no-obvios en `docs/agent-notes/` del repo destino — ver [`docs/superpowers/specs/2026-08-18-agent-notes-design.md`](superpowers/specs/2026-08-18-agent-notes-design.md)
- `agents/run-record.ts` — el registro de cada corrida de agente en `logs/runs/`, que lee el tablero (§15.5)
- `claude/claude-usage.ts` — el uso de cada cuenta de Claude, del `rate_limit_event` de cada corrida (§15.6)
- `claude/claude-plans.ts` — el plan que paga cada cuenta de Claude, Max 5× si nadie lo eligió (§19.11)
- `apps/api/tick/tick.ts` — el loop de decisión: descubre specs asignados, y por cada issue `in-progress` decide la próxima acción con el planificador, sobre las tareas y los cambios del modelo, contra los límites de `docs/BLOCKING.md`. `tick.ts` ordena los pasos; cada paso o flujo vive en `apps/api/tick/steps/` (`specs.ts`, `assign.ts`, `issues.ts`, `plan-issue.ts`, `slice-pr.ts`, `review.ts`, `issue-commands.ts`), con `work.ts`, `jobs.ts` y `scope.ts` al lado

### 4. Testing y review externo

- El agente corre los e2e del repo del producto (p. ej. Playwright en `apps/webapp/e2e/` de contoso) antes de abrir el PR — si la slice toca comportamiento de usuario, agrega o actualiza un spec y lo corre hasta que pase, en vez de dejárselo a CI.
- Pipelines: el agente monitorea CI y arregla lo que falla, pero el merge de un PR de slice lo hace siempre un humano.

- Review de GitHub Copilot: ronin no la pide. `REQUEST_COPILOT_REVIEW` se quitó el 2026-10-18: nunca se activó y no dio lo que se esperaba. Si alguien la pide a mano, sus comentarios se resuelven como los de una persona (`/fix-comments`).

#### 4.1 La review de PRs externos (`domains/review/`)

ronin revisa los PRs de personas en los repos de producto. La primera pasada busca todo lo que razonablemente puede encontrar; las siguientes miran sobre todo lo que cambió, para que la review converja en vez de abrir una ronda nueva cada vez.

**El agente escribe JSON y ronin publica.** El agente nunca escribe en GitHub: deja un `findings.json` fuera del worktree. El contrato y su validación están en `domains/review/output.ts`. Un JSON ausente o inválido hace fallar la tarea, y se reintenta el próximo tick. Un hallazgo inválido se descarta solo, con un log. El supervisor aplica las reglas de alcance, renderiza cada comentario con un template fijo (`render.ts`) y publica la review, las resoluciones de threads y las respuestas a menciones (`publish.ts`). La regla está en código, igual que el gate del merge.

**Orquestador y workers.** El `claude -p` principal lanza un worker por dimensión: correctitud, concurrencia y transacciones, seguridad, cobertura de tests, duplicación. Los workers corren con un modelo más barato (`sonnet`, fijo en el código). Ellos buscan recall: cubren todos los archivos de su dimensión y devuelven todos los candidatos. El juicio no se delega: el orquestador verifica cada candidato contra el código, descarta lo que no se sostiene, fusiona duplicados y fija el tipo y la severidad. Un modelo más barato en los workers cuesta, como mucho, recall. Con varios agentes por review, las reviews simultáneas se limitan a 2, porque agotaban el límite de sesión de la cuenta.

**Hallazgos sistémicos.** Si un hallazgo es una instancia de una clase (check-then-act, una validación que se puede saltar, un input que no se revalida después de tomar un lock, un chequeo de autorización que falta), se reporta uno solo, con todas las ubicaciones y el arreglo de fondo. Un mecanismo distinto es otro hallazgo.

**Alcance y convergencia** (`scope.ts`):

- **Modo.** Es `full` si no hay una review previa utilizable, e `incremental` si la hay.
- **El último SHA revisado sale de GitHub.** Es el `commit_id` de la última review del bot, porque toda review se publica como review formal con `commit_id`, incluso un cierre sin hallazgos. Se ancla con `refs/ronin/reviewed/<n>` para que `git gc` no lo borre después de un force-push.
- **Lo que cambió se decide por contenido, no por historial.** Una línea que el PR agrega en el head es _cambiada_ si su contenido no estaba entre las líneas agregadas en el diff del SHA revisado antes; si estaba, ya se revisó. Así funciona con amend, rebase o merges de la base dentro de la rama.
- **Sobre lo ya revisado** (solo en `incremental`) se descartan los 🟡 y las 🧹. Los 🔴/🟠 de tipo 🐞 o ❓ pasan si traen escenario y evidencia. En modo `incremental` un subagente se dedica al delta.
- **Sin contradecirse.** El agente recibe todos sus threads previos, abiertos y resueltos. No vuelve a levantar lo resuelto, salvo una regresión, ni propone lo contrario de una sugerencia anterior, salvo un 🔴 que explique por qué. El supervisor descarta un hallazgo nuevo en el mismo archivo y categoría, a 5 líneas o menos de un thread abierto del bot.
- **Una mención** se atiende sin restricción de alcance.

**Fixes que se revisan a sí mismos.** `fix-findings` (#836), cuando cambia código, revisan su propio diff con el mismo criterio antes de pushear: ¿introducen un bug?, ¿contradicen el criterio o una sugerencia previa del bot? Lo que no pueden corregir lo dicen en su respuesta.

**Formato del comentario.** Muestra lo necesario para decidir sin expandir nada, en el orden en que se decide:

1. El título dice la consecuencia.
2. El origen: lo introduce, lo empeora o ya existía. Uno que ya existía se publica como 🟡.
3. Cómo pasa, en 5 pasos o menos, con el resultado y lo que se esperaba.
4. Dónde, con 3 links como máximo.
5. La corrección en una oración. Si entra en el rango anclado (10 líneas o menos), va como bloque `suggestion`.

El tipo dice qué acción pide: 🐞 defecto, ❓ decisión (cuando puede ser intencional, como una pregunta de sí o no) o 🧹 mejora. La severidad tiene pisos: saltarse una regla de negocio es 🔴, y un artefacto generado roto o un contrato de API cambiado es al menos 🟠. Al final va un prompt para IA, colapsado. El resumen de la review trae la tabla de hallazgos y un prompt combinado. El cierre es «LGTM 🚀», «Sin observaciones nuevas; quedan N abiertas» o «✅ Ajustes confirmados», según el estado real. Cada comentario empieza con un marcador `<!-- ronin:finding … -->`, con el tipo, la severidad, la verificación, el modo, el alcance y el hash del criterio usado.

**Verificación con tests.** Solo para 🐞 🔴/🟠 en PRs que no vienen de un fork, como mucho 3 por corrida. El agente escribe un test en el worktree, nunca lo commitea, y lo corre:

- Si falla mostrando el defecto, el hallazgo es «Comprobado» y lleva el test.
- Si pasa, el hallazgo se descarta.
- Si no se pudo escribir o correr, queda «Razonado».

En un fork no se ejecuta nada.

**El criterio** está en `prompts/external-review-criteria.md`: las dimensiones, la severidad, los tipos, las clases sistémicas y lo que no se marca. Se lee en cada corrida desde ronin, nunca del repo revisado, así que ajustarlo es un PR de markdown sin rebuild. Antes de cambiarlo, `pnpm review:dry-run` corre la review sobre un PR y un commit, y escribe lo que publicaría sin tocar GitHub. `pnpm fix:replay` hace lo mismo con un fix.

### 5. Parte visual

Para flujos complejos, el spec incluye un link a un proyecto de Claude Design. El agente lo sincroniza vía MCP (`DesignSync` / skill `/design-sync`) para obtener la propuesta de componentes, en vez de improvisar el diseño visual.

### 6. Notificaciones

Los bloqueos se notifican por email solo cuando son reales, no en el progreso rutinario (para evitar fatiga de alertas): van a quien eligió _Bloqueos_ del repo en Ajustes, o a `NOTIFY_TO` (§19.5). Las credenciales de Gmail van en variables de entorno (`GMAIL_USER`, `GMAIL_APP_PASSWORD`).

La misma cuenta manda otros dos correos, cada uno solo cuando alguien tiene algo que hacer:

- **Los del portal de pedidos** (§16.7): a la persona que pidió y al equipo del repo.
- **Los de las reuniones** (§17.5): al equipo del repo, cuando ronin propone trabajo que revisar.

Cada persona del equipo elige, repo por repo, qué le llega (Ajustes → Notificaciones, §19.5). Mientras no elige, vale la lista `portal.notifyTo` de la configuración del repo; sin nadie, `NOTIFY_TO`. Un repo nunca recibe lo de otro.

### 7. Identidad del agente en GitHub

**Mis cuentas (#617).** Cada persona conecta su propia cuenta de una integración con un token suyo (`person_accounts`, sellado con `RONIN_CONNECTIONS_KEY`, propósito `person-account`; `domains/access/my-accounts.ts`). Lo que el tablero hace en GitHub a su nombre va con ese token (`tailnet.ts` lo pone en la sesión de cada pedido), y el registro mergea a su nombre con él antes que con el token de su sesión (`dashboardTokens`, `personGithubToken`). Por ahora, solo GitHub, y el token tiene que ser de la cuenta con la que entró.

**Preajustes en vez de modos (#617).** El código no pregunta por el modo: pregunta por el ajuste que importa (`platform/config/install.ts`, que se lee con `install()`): `people` (una persona o un equipo), `ownAccount` (si la cuenta de ronin en GitHub es la de una persona), `takes` (solo lo delegado, o todo lo que se le da), `webhooks`, `probe` y `previews` (en esta máquina o en la tailnet). «personal» y «equipo» son preajustes que los completan; cada uno se puede cambiar por separado en `.env`.

**La sonda también en equipo (#617).** Con webhooks, la sonda de cada repo (`scheduleProbes`, cada 1 a 10 minutos) es una red de seguridad: un webhook perdido espera 10 minutos como mucho, no hasta el tick siguiente. Para no duplicar lo que ya trajo un webhook, un cambio no pide un tick si llegó una entrega de ese repo (un trabajo `event`) desde la sonda anterior, y la primera sonda de cada repo solo toma el estado.

**El GitHub de cada workspace (#688).** Cada workspace configura su GitHub: su App o su token, en su conexión de código. Un workspace nuevo nace con una conexión propia, vacía; uno que compartía la del principal recibe la suya al configurarla (`ownCodeConnection`, `domains/workspaces/connections.ts`), con sus issues si eran de GitHub en ella. El principal se edita en el lugar, porque la importación del modelo lo vuelve a apuntar a la suya cada hora; los que todavía la comparten cambian con él. En cada repositorio, ronin va con la identidad de su workspace: `config.githubToken` y `config.githubLogin` son getters que, en el contexto de un repositorio (`withActiveRepo`), devuelven los de su conexión (`platform/integrations/registry/identities.ts`, cargado al arrancar y cada minuto, con el token de la instalación de una App renovado ahí), y fuera de uno, o con la conexión del principal, los de la instalación. Así la capa vieja (`gh`, `ghApi`), las corridas (`GH_TOKEN`) y la sonda van con el token del repositorio sin cambiar sus llamadas. Los commits de los agentes en un workspace con App van a nombre de su bot (`worktree.ts`), y los webhooks se aceptan con el secreto de cualquiera de las Apps. Un workspace sin credencial no toma trabajo; sus lecturas caen en la de la instalación.

**La identidad de ronin en GitHub (#617).** Ajustes → Integraciones → GitHub dice cuál es: su GitHub App, una cuenta de servicio o la cuenta de una persona (`identityOf` en `domains/workspaces/integrations.ts`). La de una persona solo con una (`people: 'one'`): con más, lo que ronin escribe saldría a su nombre y esa persona no podría aprobar sus pull requests. Por eso, con `people: 'many'`, _Reconectar con otro token_ rechaza el de alguien del equipo (su usuario, o la cuenta que conectó en «Mis cuentas»), y si la identidad ya es una de ellas, la página lo avisa.

Los issues/PRs los abre la cuenta de GitHub dedicada `ronin` (no la cuenta personal de quien corre el supervisor) — así el historial de autoría es honesto sobre qué hizo un humano y qué hizo el agente, y el approval-gate del merge (§ Principios de diseño) tiene sentido: el aprobador y el autor nunca pueden ser la misma persona por accidente.

Se eligió un token de cuenta dedicada (fine-grained PAT) sobre un GitHub App — ver docs/superpowers/specs/2026-08-19-multi-repo-pat-auth-design.md para el detalle completo de la decisión — por simplicidad de setup: sin registrar un App, sin private key, sin installation ID, y sin necesitar una segunda cuenta separada solo para ser mencionable (a diferencia del diseño original de este documento). El costo aceptado: el token es estático (sin JWT ni refresh automático — se rota a mano antes de que expire), y si algún repo futuro viviera en una org con billing por seat, la cuenta colaboradora consumiría uno.

**Setup manual (no automatizable, pasos para el dueño de cada repo):**

1. Crear la cuenta de GitHub dedicada `ronin` (o el nombre que prefieras) e invitarla como colaboradora en cada repo de ronin.
2. Generar un fine-grained PAT desde esa cuenta (Settings → Developer settings → Personal access tokens → Fine-grained tokens), scopeado a esos repos, permisos Contents/Issues/Pull requests en read-write, con expiración.
3. Setear `RONIN_GITHUB_TOKEN` (el token) y `RONIN_GITHUB_LOGIN` (el username de la cuenta) en el `.env` del supervisor — nunca commitear el `.env` (ya está en `.gitignore`).

**Verificación:** `pnpm smoke-test` confirma que el token autentica como `RONIN_GITHUB_LOGIN` y que puede leer cada repo de ronin — correrlo después de cualquier cambio de credenciales antes de asumir que quedaron bien.

### 7.1 Permisos de las invocaciones headless

`claude -p` corre sin nadie mirando, así que el modo de permisos por defecto (confirmar cada tool call) se cuelga. Se decidió explícitamente `--permission-mode bypassPermissions` — sin ningún gate — en vez de una allowlist curada, priorizando autonomía sobre contención granular.

La única contención real es que **cada tarea corre en su propio git worktree desechable** (`src/platform/git/worktree.ts`), nunca en el checkout principal (`productRepoPath` en la configuración del repo) — así un comando destructivo lanzado por error solo puede arruinar ese worktree, que se puede recrear desde cero. Esto es una mitigación, no una garantía: un comando que apunte fuera del worktree (paths absolutos, `cd`, etc.) no está bloqueado por nada. Reconsiderar si en algún momento el blast radius observado no compensa la autonomía ganada.

Segunda limitación encontrada en el primer dry run: el prompt de una tarea puntual no acota lo que el agente puede decidir hacer con `gh`/`git` más allá de esa tarea — si lee contexto que contiene instrucciones para _otras_ situaciones (ej. el propio template del issue), puede actuar sobre ellas aunque no vengan de su prompt. Mitigado parcialmente pasando solo la información mínima necesaria en cada prompt (ver §10) en vez de decirle al agente que lea documentos completos con instrucciones para roles que no son el suyo.

### 7.3 Acciones y skills (#257, `platform/actions/`, `plugin/`)

Lo que un agente cambia fuera de su checkout (responder, resolver un hilo, subir) deja de ir por `gh` y `git push` con el token de escritura y pasa por **acciones de ronin**: el agente las pide, ronin las valida y las ejecuta con su token. Las reglas que los prompts repetían («amend, nunca un commit nuevo», «nunca @nombre», «solo los hilos listados») quedan en código.

- **Catálogo** (`catalog.ts`): cada acción con su esquema en zod y las reglas del alcance de la corrida (`RunScope`): el PR, la rama, el commit con que empezó, los hilos y los comentarios que la dispararon, y qué acciones tiene. `git.push` solo acepta un amend del commit inicial sin cambios sin commitear. Una respuesta no puede mencionar a nadie (un scope de npm y lo que va entre comillas invertidas no cuentan).
- **Servidor** (`server.ts`): uno por corrida, HTTP en loopback, con una credencial al azar que vale para esa corrida. Atiende una acción a la vez, guarda cada llamada (las rechazadas también) y lo que dijo `result.report`. Un error de ronin no le llega al agente: solo que falló. La credencial sola no alcanza: desde que arranca el `claude` de la corrida, el servidor solo atiende a ese proceso y sus descendientes; mira en `/proc` quién tiene abierta la conexión (`peer.ts`, que necesita `SYS_PTRACE` en el runner para leer los procesos de otro usuario). Así, una corrida que le saque la credencial a otra del mismo repo no puede usarla.
- **Ejecutores** (`executors.ts`): con las funciones de `github.ts`, dentro del `withActiveRepo` de la corrida. El push va con `--force-with-lease` sobre el commit inicial: si alguien subió algo mientras, no se pisa y el agente se entera.
- **Cliente** (`bin/ronin-act`): un CLI sin dependencias ni secretos; la lista de acciones y sus argumentos se la pide al servidor. CLI y no MCP: en el spike de #257 costó lo mismo o menos, y con muchos hilos MCP gasta un turno por acción.
- **Skills** (`plugin/skills/`): lo que la corrida hace, cargado con `--plugin-dir` como `ronin:<skill>` en toda corrida de `runAgentTask`, sellada o no, con acciones o sin ellas. `--setting-sources user` deja afuera los settings, hooks y skills del `.claude/` del repo del producto; su CLAUDE.md sigue cargando. El prompt de una corrida con skill lleva solo lo de esa corrida (el repo, el PR o el pedido, sus datos, dónde escribir la salida) y qué skill usar; el comportamiento, las reglas y el formato de la salida están en la skill. Toda tarea tiene la suya (fase 4 de #257), salvo `commit-subject`, una llamada al modelo sin herramientas. Los datos de una preview (`prepare-preview-data`, `preview-seed-catalog` y `preview-data-delta`) comparten la skill `preview-data`, una sección por trabajo, y el prototipo del portal (`portal-prototype`) usa `prototype`. La review de un PR, la tarea `review-pr` (#836), usa la skill del mismo nombre, con `decide: person` para el PR de otra persona y `decide: agent` para la interna de uno de ronin: el prompt dice de quién es el PR, si la ronda es completa o incremental y si puede correr su código, y trae los criterios, los hilos anteriores y la forma del JSON (`FINDINGS_JSON_CONTRACT`, de `review/output.ts`, la misma que valida ronin). Los revisores especializados no son la skill: siguen saliendo del archivo `--agents` que arma `reviewAgentDefinitions`. Las corridas del portal usan `read-request` (leer un pedido, `portal-request`, y las respuestas de su entrevista, `portal-interview`) y `reproduce-error` (`portal-reproduce`); el prompt dice en qué punto está el pedido y cuántas preguntas, rondas de entrevista, ajustes o reintentos le quedan. La presentación de un PR (§15.16) y las preguntas sobre unas líneas las hace el compañero del PR con la skill `present-pr`. La lectura de una reunión (`meeting-read`) usa `read-meeting`, con el prompt diciendo si el repo usa Linear y el máximo de cada lista (`LIMITS`, `meetings/proposals.ts`). Las cinco tareas de una exploración comparten `explore`, una sección por trabajo, con los charters, las señales y la escala de gravedad; el prompt trae la función, el charter, la semilla, el conocimiento del equipo, los hallazgos que ya hay y la forma de la salida (`RESULT_JSON_CONTRACT` y `VERDICTS_JSON_CONTRACT`, de `explorations/output.ts`). `resolve-conflicts` y `write-update` usan la skill de su nombre.
- **Entorno sellado** (`integrations/claude/process.ts`, `sealedAgentEnv`): ninguna corrida hereda el entorno de ronin (que trae todo `.env`), sino uno armado desde cero: lo que necesitan las herramientas (`AGENT_ENV_KEYS`), su configuración de Claude y el token de su cuenta, `GH_TOKEN` y las variables de las acciones.

- **Token de lectura** (`github/read-token.ts`): con la GitHub App de ronin configurada (`RONIN_GITHUB_APP_ID`, `RONIN_GITHUB_APP_KEY_PATH`), cada corrida con acciones recibe como `GH_TOKEN` un token de instalación de solo lectura, limitado al repo de la corrida y que vence en una hora; el de escritura queda en ronin. Si la App no lo puede dar, la corrida no arranca: nunca vuelve a leer con el de escritura. Sin App, el agente lee con el de escritura, como antes. La App solo lee: lo que escribe ronin sigue saliendo de su cuenta.

- **Un usuario por corrida** (`agents/agent-user.ts`): en la imagen, cada corrida de agente (con acciones sobre una rama, o sellada) corre como un usuario propio, no como root. Lo pide al empezar (`leaseAgentUser`) y lo devuelve al terminar, salga bien o falle (`releaseAgentUser`): un uid que ninguna otra corrida tiene mientras dura, un HOME vacío (`700`) y su propio clon (`705`), sin nada compartido con otra corrida. Con un usuario por cuenta de Claude, como antes, las corridas de una cuenta compartían el uid: una podía escribir en el clon (`.git/hooks`, `.git/config`) o el HOME (`~/.gitconfig`, `~/.bashrc`) de otra, o dejar un proceso andando para la siguiente, y lo que dejaba corría dentro de la otra corrida, que puede usar sus acciones.
  - **Lo que dura más que una corrida** (el checkout de una preview y sus dev servers, la app de una exploración, la de un prototipo, el checkout de unos conflictos) tiene un usuario propio mientras exista el checkout (`leasedCloneAt`), y las corridas que trabajan en él van como ese usuario: lo comparten a propósito. Se devuelve cuando el checkout se borra (`removeAppCheckout`, `releaseCheckout`). Un clon que ningún usuario tiene (uno de antes, o uno cuyo usuario ya se devolvió) no es de confianza: no se corre nada en él, y quien lo necesita lo vuelve a hacer.
  - **El préstamo** es un archivo por usuario en `agentLeasesDir` (en `/data`, de root), creado con `link()`, que falla si ya existe: un usuario nunca tiene dos dueños. Guarda el pid de quien lo pidió (con el inicio del proceso, para que un pid reusado no cuente), para qué y, si dura con un checkout, su ruta. La API y el runner lo comparten, como comparten los procesos (`pid: service:procs`). Un préstamo cuyo dueño ya no corre, y cuyo checkout ya no está, se puede retomar.
  - **Antes de usarlo y al devolverlo,** ronin mata todos los procesos del uid (`pkill -KILL -U`, en los dos contenedores) y borra su HOME y lo suyo en `/tmp`, `/var/tmp`, `/dev/shm`, `/run/lock` y `/dev/mqueue`. Un uid que no se pudo limpiar no se entrega. Cada contenedor tiene su `/home` y su `/tmp`: un marcador por uid, junto a los homes, dice qué préstamo lo usó último ahí, y la primera vez que otro lo usa en ese contenedor se limpia lo que quedó.
  - **Los uids** van por encima de `RONIN_AGENT_UID_BASE` + 5000 (los de antes, uno por cuenta, quedan por debajo), con nombre `agent-<n>`. El uso y el plan siguen siendo de la cuenta de Claude (`claudeConfigDir`): el uid ya no tiene que ver con ella.
  - **Los repos:** el directorio de cada repo de ronin (`/repos/<org>/<repo>`) queda con `750` y un grupo propio del repo, con un gid que sale de su nombre. Ese grupo es el principal de los procesos de la corrida, y el único: node descarta los grupos adicionales al cambiar de usuario. Así una corrida lee el clon compartido de su repo y no el de otro. Su clon y su HOME no le dan nada al grupo, así que otra corrida del mismo repo no los abre; el clon sí lo pueden leer los demás, para que los contenedores de la app que lo montan lo lean con sus propios usuarios.
  - No lee el entorno de ronin (`/proc` de sus procesos), `/data`, los certificados de Docker ni el socket de Tailscale: el entrypoint los cierra (`lock_down`). Sin Docker en su entorno: los servicios de sus tests van por acciones. Fuera de la imagen (un runner a mano) no hay usuarios y todo corre como ronin.
- **Configuración de Claude por corrida** (`claude/run-config.ts`, `claude/claude-tokens.ts`): la carpeta de la cuenta (`/claude/<cuenta>`) es solo de root (`lock_down`) y no se le presta al agente. Cada cuenta se conecta una vez con `claude setup-token`, un token OAuth que dura un año y se pega en la página de Claude de un workspace (19.11). Cada corrida como el usuario del agente recibe una configuración propia, vacía: root la crea en `claudeRunsDir` (al lado de los homes de los agentes, en un directorio de root que solo root lista, `711`), se la da a ese usuario con `700`, y la corrida va con `CLAUDE_CONFIG_DIR` apuntando ahí y el token en `CLAUDE_CODE_OAUTH_TOKEN`. Lo que la corrida escriba ahí (settings, hooks, CLAUDE.md, sus sesiones) no lo lee ninguna otra: al terminar, salga bien, falle o se corte por tiempo, root la recupera y la borra. Sin token, la corrida no arranca (`ClaudeTokenMissingError`) y el bloqueo dice qué hacer. Ninguna corrida recibe un `ANTHROPIC_API_KEY`, aunque esté en el entorno de ronin. El uso se sigue guardando a nombre de la cuenta (`claudeConfigDir`), no de la carpeta de la corrida. Las corridas que todavía van como root siguen con la carpeta de la cuenta y su `claude login`.
- **Clon del agente** (`git/agent-clones.ts`, `agentCloneAt`): esa corrida no usa un worktree del repo compartido, cuyo `.git` (config y hooks) root usa después, sino un clon propio del usuario `agent` (`--shared`: lee los objetos del compartido y guarda los suyos), con `origin` en GitHub. Root nunca corre git dentro de él: el estado del checkout lo lee como el agente, y `git.push` trae el commit por un bundle que escribe el agente, lo vuelve a comprobar en su repo y sube desde ahí.
- **El taller de un PR** (#898, `agents/workshop.ts`): en la rama de un PR (la de una slice de ronin o la de una persona), el clon y la sesión del agente quedan de una corrida a la siguiente, hasta que el PR se mergea o se cierra. Cada corrida empieza en `workshop-<rama>` desde la rama como la tiene `origin`, igual que un clon nuevo: se descarta lo que una corrida dejó sin subir, pero no lo que git ignora (sus dependencias instaladas, sus builds). La excepción es una corrida que se cortó (#950: sin cuota a mitad de camino, `AgentQuotaError` sin `gated`, o pasada de tiempo, `AgentTimeoutError`): guarda su sesión aunque no terminó, `workshop.json` queda con `interrupted`, y la siguiente empieza en el árbol que dejó, sin `reset` ni `clean`, con el aviso `INTERRUPTED_RULE` al principio del prompt. La corrida siguiente que termina, bien o con otro error, quita la marca. La corrida retoma la sesión de la anterior (`--resume`, el motor de #841): quien atiende una review es el agente que escribió el código. El clon tiene un usuario propio mientras vive (`checkout` en el préstamo), y trabaja en él una corrida a la vez (el lock `workshop:<repo>:<carpeta>`; la siguiente espera). Al lado, en `workshop-<rama>.agent/`, quedan la configuración del agente con sus sesiones (`claude/`) y `workshop.json` (la rama, la última sesión y cuándo se usó). El tick borra el taller de una rama sin PR abierto que nadie usó en la última hora (`sweepWorkshops`), o en la última semana si su última corrida se cortó: la espera de la cuota puede durar hasta que vuelva la semanal. El planificador, con la limpieza del disco, borra los clones usados hace más tiempo cuando todos juntos pasan de `WORKSHOP_DISK_GB` (30 por defecto), y sus sesiones quedan para la próxima corrida (`pruneWorkshops`). Fuera de la imagen, sin usuarios de agente, las corridas siguen en un worktree de ronin. La preview del PR corre en el taller (§12, parte 4): mientras tiene una, arriba o pausada, `workshop.json` lo dice (`app`) y ni el tick ni el límite del disco lo borran; una corrida que empieza le devuelve a su usuario lo que los contenedores de la app dejaron como root.
- **Servicios de los tests** (`domains/runtime/services.ts`, acciones `services.up` y `services.run`): el agente no tiene Docker, así que ronin levanta por él los compose que nombra el `ronin.app.json` **de la rama base** (en un worktree propio de la corrida; nunca el compose del checkout, que el agente puede editar), con los puertos publicados movidos a puertos libres de localhost y los montajes del repo apuntando al clon del agente. `services.up` devuelve el puerto de cada servicio; `services.run` corre un comando dentro de uno (un SDK que solo está en el contenedor), con su salida y su código, y corta a los 9 minutos, bajo el máximo de una llamada a Bash del agente. Lo que el contenedor escribe en el clon vuelve a ser del agente. Un proyecto de compose por corrida, que se baja al terminar.
- **El stack de la app** (`appStack` en `domains/runtime/services.ts`, acción `app.exec`): una corrida sobre una app que ronin ya levantó (una preview, un prototipo, una reproducción) corre un comando en un servicio de su stack, como `psql` en su base de datos. Por defecto en el contenedor que ya corre (`compose exec`), y con `oneOff` en uno nuevo del servicio (`compose run --rm`), para tests que necesitan sus herramientas. El stack sale del estado que dejó `appUp`, nunca del checkout, y el servicio tiene que estar en él. Devuelve lo mismo que `services.run` y corta igual a los 9 minutos. Con `stdin` (`--stdin-file` en `ronin-act`), el comando lee un script, como uno SQL para `psql`, sin comillas que escapar; sin él, lee una entrada vacía, así un comando que espera su entrada termina en vez de esperar hasta el corte.
- **El compañero de un PR** (#898, parte 2, `domains/review/companion/`): lo que se pregunta sobre unas líneas seleccionadas en _Archivos_ (`pr_questions`) lo responde el agente del taller del PR, en un proceso propio por PR (`daemon.ts`, lanzado como el de una app por `worker.ts`, como la edición en vivo). El proceso es el agente del repo en una conversación que queda arriba (`LiveAgent`, con acceso `read`: `claude -p` con `Read`, `Glob` y `Grep`, o `codex app-server`) y toma las preguntas de a una, la más vieja primero. Sigue desde una copia de la sesión del taller: la sesión que escribió el código queda como estaba. La copia se guarda en `workshop.json` (`questions`), y el proceso siguiente la retoma mientras la sesión del taller sea la misma. En un PR sin sesión, la primera pregunta lee antes el diff, y esa sesión pasa a ser la del taller (`openWorkshop`, `keepReading`). Abrir el taller trae el clon a la rama de `origin` si nadie trabaja en él; si una corrida lo tiene, lee el clon como está, y la pregunta avisa al agente cuando el clon está en otro commit. El proceso dice que está arriba cada 10 s (`pr_companions.beat_at`), y la API lo lanza con una pregunta si no lo está (`ensureCompanion`). _Archivos_ abierto lo dice cada minuto (`watched_at`). El proceso se va a los 3 minutos sin eso, o a los 30 sin preguntas. Antes de irse, deja de decir que está arriba y toma lo que quedó pendiente, así una pregunta que llega en ese momento la responde él o lanza otro. Un lock por PR (`companion-<n>`) evita dos procesos. Un proceso que se fue sin avisarlo (lo mató un reinicio) sigue pareciendo arriba hasta 30 s: mientras el tablero lee una pregunta o una presentación que espera, la API lo vuelve a lanzar si hace falta (`keepCompanion`), y el proceso nuevo devuelve a la cola lo que el anterior dejó a medias (`requeue`). También arma la presentación liviana del PR cuando alguien la pide (parte 3, §15.16).
- **Los cambios pedidos al compañero** (#898, parte 6, `companion/changes.ts`, `changes-store.ts`, `platform/git/workshop-commits.ts`): lo que se pide en _Archivos_ (sobre unas líneas, el tipo _Cambio_) o en _Cambios pedidos a ronin_ (en _Archivos_ y en la pestaña Preview) va a `pr_changes` (0066), y lo hace el compañero, de a uno. Para el primero, el proceso vuelve a levantar su agente con `Edit` y `Write`, sobre la misma sesión. También le da `Bash`, solo para `ronin-act` (`--permission-mode dontAsk` con `--allowedTools`: cualquier otro comando se rechaza), y un servidor de acciones con `app.exec` sobre el stack del taller (`companion/preview-actions.ts`): con eso ajusta un dato de la preview en su base cuando se lo piden. Ese dato no es un commit y se pierde si la preview se levanta de cero. Lo que el agente escribió (sus `Edit` y `Write`, no lo que deja el dev server) queda como un commit en el taller, hecho por el usuario del clon, con quien lo pidió en el cuerpo, y **no se sube**: la preview, que corre desde el taller (§12), lo muestra al recargarse. Un PR con varios cambios corre una sola vez el CI, la review interna y la actualización de la preview, cuando se envían. Mientras hay commits sin enviar, `workshop.json` lo dice (`changes`, con dueño y el commit del que salieron): `ready` no trae el clon a `origin` (la preview y las preguntas leen lo que hay) y `inWorkshop` espera, así que ninguna corrida de ronin en el PR los pisa. Cada cambio y cada acción se hacen con el lock del taller (`whileWorkshopFree`); si una corrida lo tiene, esperan 30 s y vuelven a intentar. Las acciones (`pr_change_actions`) las hace también el proceso, el único que toca el taller: **enviar** (en un commit con el mensaje que se escribe o uno por pedido; rebasado sobre el head del PR si se movió, y si choca no se sube nada; con lease), **descartar** (el taller vuelve al commit del que salieron), **deshacer** el último (solo el de quien lo pide; el siguiente pedido se lo cuenta al agente) y **apartar**: sin un pedido o una acción de su dueño durante una hora (`pr_companions.changes_at`), el tick los manda a `<rama>-vivo` (`keepIdleChanges`) y el taller queda libre. Por ahora pide cambios una persona a la vez: quien tiene cambios sin enviar es su dueño hasta que se envían, se descartan o se apartan (`ChangeRefused`); cada commit ya dice quién lo pidió, para abrirlo después a una cola de varias personas.
- **Los commits en _Archivos_** (#946, `items/commits.ts`, `CommitPicker`, `CommitFiles`): un menú en la barra elige qué se ve: el PR entero, uno de sus commits o los cambios pedidos al compañero sin enviar (uno o juntos). Los del PR y sus archivos los lee la API de GitHub (`pulls/<n>/commits`, hasta 250, y `commits/<sha>`; un commit no cambia, así que lo leído queda). Los sin enviar son las filas `done` de `pr_changes`, y su diff lo lee la API del clon del taller con `git diff` (`workshopDiff`): comparte el volumen de los clones con el runner, lee como root sin tocar el índice ni los archivos, y nunca un commit que no sea del PR o de un cambio sin enviar. Un commit se muestra solo para leer, con el visor de la sesión en vivo (`DraftFiles`): sus líneas no son las del head, donde va un comentario.
- **Implementar** (`implement-slice`, `fix-issue`, skill `implement`): la corrida trabaja en su propia rama, en el taller de la rama (`agents/workshop.ts`: la rama como está en origin si ya existe, o nueva desde su base; el clon y la sesión quedan para la corrida siguiente). `git.push` en modo `branch` acepta lo que haya construido sobre su base, con un lease sobre lo que la rama tenía en origin al empezar (nada, si no existía). `pr.create` abre el PR de esa rama: la base y si es borrador los decide ronin. Desde #501 (B4) lo abre por la integración de código del workspace (`ModelWrites.openChange`, la herramienta `RunOpenChange` de la corrida), lo anota en el modelo (el cambio y la tarea en revisión) y le pone en la primera línea la referencia que da la integración de issues (`changeReference`), con el marcador `<!-- ronin:work -->`: en GitHub Issues, `Closes #N` para `fix-issue` y `Parte de #N` para una slice; en Linear, `Fixes ENG-12` o `Part of ENG-12`. El PR de una slice no cierra nada: mergeado, cerraría el issue con slices pendientes y ronin lo daría por terminado (le pasó al #515 de contoso tras la slice 1 de 12). Por eso `pr.create` rechaza cualquier palabra de cierre de GitHub (`Closes`, `Fixes`, `Resolves` y sus formas) en lo que escribe el agente, y `pr.update-body` una que la descripción actual no tenía y una descripción que no empiece con la línea que puso ronin. `fix-issue` puede preguntar en su issue con `issue.comment`, y su estado (`done` o `needs-info`) viaja en `result.report`, que `runAgentTask` deja como la línea `RONIN_STATUS` que el tick ya lee. Desde B6a, el tick toma un trabajo por su issue en el tracker, no por un número de GitHub (`WorkTarget`). Un trabajo de otro tracker trabaja en las ramas de su clave (`ronin/eng-12/slice-1`). Como `gh` no muestra su issue, recibe en el prompt el issue y sus últimos comentarios (`ModelWrites.conversation`), y `issue.comment` comenta allá por el contrato de issues (`ModelWrites.comment`, la herramienta `RunComment`). Los otros modos de push: `amend` (los arreglos sobre un PR) y `fast-forward` (commits nuevos encima, sin reescribir lo que ya se revisa). `issue.update-body` reemplaza la descripción del issue o le agrega texto al final, según la corrida: `spike` (skill `spike`) le agrega su sección y responde a quien lo pidió con `issue.comment`, sin subir nada. `fix-e2e` (skill `fix-ci`) arregla el CI de un PR de ronin con un amend, como los arreglos de review, sin escribir nada más en GitHub. La skill `write-spec` ya no es una corrida: es la del agente de la conversación del spec (§1.0). `revise-spec` (skill `revise-spec`) sube commits nuevos encima (`fast-forward`), porque el equipo revisa el spec commit por commit, y responde cada mención. Deja el mockup en su carpeta de salida, y ronin lo muestra en un navegador que solo abre la página misma y lo que trae en línea (`renderHtmlToPng`): otro `file:` metería en la imagen publicada un archivo que el agente no puede leer. `resolve-conflicts` hace el merge, el commit y el push en un clon del agente, con git corriendo como su usuario, y sube el merge como `git.push` en `fast-forward`; el agente, sellado, solo resuelve los archivos.
- **Planear** (`plan`, skill `plan-slices`, acción `tasks.set`, #501 B3): la corrida no edita la descripción del issue. Deja los títulos de las slices con `tasks.set` (de 1 a 30, en una línea y sin menciones), que ronin guarda como las tareas del trabajo (`ModelWrites.planTasks`, por la herramienta `RunTasks` de la corrida); llamarla otra vez las reemplaza. El checklist del issue sale de ahí, por el outbox.
- **Abrir un issue pedido en un PR** (acción `issue.create`, skill `open-issue`, #458): antes de las acciones, una mención que pedía un issue se resolvía con `gh issue create` y el token de escritura. Ahora lo pueden hacer solo las corridas que pide una persona: `fix-findings` con los hallazgos de una persona (`newIssues` en el `RunScope`). `fix-findings` con los de la review interna y las de implementar no pueden. Lo controla el código: como mucho 3 por corrida (`NEW_ISSUES_MAX`), sin `@` seguido de un nombre, el comentario que lo pidió entre los que dispararon la corrida (`fromCommentId`, obligatorio si son varios), y al final de la descripción ronin agrega de qué PR y comentario salió (o que se pidió desde el tablero). Sale de la cuenta de ronin, sin asignar salvo `assignRonin` (la skill lo permite solo si el pedido lo dice), y toma el proyecto de Linear del issue del PR (`queueLinearAssignment` con `fromIssue`). Los caminos que llegan ahí: una mención en un comentario general o en una línea, en GitHub o desde la pestaña Archivos, y un pedido desde el tablero (#446). Un comentario general en el PR de una persona sigue siendo una review de solo lectura (`review-pr`) y no abre issues.
- **Corridas de una conversación** (#841, `agent-task.ts`, `conversation`): una corrida puede retomar la sesión del agente de una corrida anterior (`--resume`). La sesión queda en un directorio de configuración que se conserva entre corridas (`withClaudeConfig` con `keep`), y que el usuario de cada corrida recibe con `chown`. Al terminar, la corrida le dice a quien la pidió con qué sesión quedó. El checkout tiene que estar siempre en la misma ruta, porque el agente guarda cada sesión según la carpeta donde corrió. `sessionKept` (`platform/agents/conversation/session.ts`) dice si la sesión sigue ahí. Si no, la corrida empieza una sesión nueva y recibe la conversación entera. `resumable` arma la sesión de una conversación por su número (`<tipo>-<n>.agent`, junto a los checkouts) y `sweepSessions` le sirve al tick para borrar las que terminaron. Con `fork` (`--fork-session`), la corrida sigue desde una copia y la sesión retomada queda como estaba. La usan la lectura de un pedido del portal (16.3), la de una reunión (17.3) y las preguntas sobre la presentación de un PR (15.16), que retoman una copia de su sesión.
- **Corridas selladas de solo lectura** (`agent-task.ts`, `sealed`): las tareas que no escriben en GitHub y dejan su resultado en archivos —`review-pr`, `portal-request` y `portal-interview`, `meeting-read`— corren como un usuario propio de la corrida, con el token de lectura y sin acciones de escritura, y sin los settings del `.claude/` del repo (`--setting-sources user`). Escriben solo en su carpeta de salida (`outputDir`), que reciben para la corrida con lo que ronin dejó ahí para leer (las notas de una reunión, las imágenes de un pedido, copiadas desde `/data`); al terminar, ronin la aparta de un solo paso y se queda solo con sus archivos normales (`reclaimOutput`): nunca con un enlace, que podría apuntar a un archivo que el agente no puede leer y que una review publicaría. La review de un PR corre en un clon del agente en el SHA del PR (`ensureAgentPrClone`), y si puede correr su código, pide los servicios con `services.*`.
- **Sin MCP de la cuenta** (`integrations/claude/process.ts`): toda corrida va con `--strict-mcp-config`, así que los conectores de claude.ai y los MCP de la cuenta de Claude no entran; solo los que la corrida pasa.

Lo que queda: dos corridas del mismo repo pueden leer el entorno de la otra mientras viven, pero lo único que les sirve de ahí es el token de lectura de ese mismo repo. Corren así, con la skill `fix-findings` (#836), los hallazgos de una persona en un PR de ronin o en uno ajeno —sus pedidos desde el tablero, cada uno respondido donde se hizo, y con _Ajustar_ los hilos abiertos, resueltos solo los que cambiaron código— y lo que encontró la review interna de un PR de ronin, que no publica nada: sus únicas acciones son el push y la descripción, donde deja como preguntas los bloqueos reales; en un PR de ronin, la corrida además pone al día la descripción con `pr.update-body`, que rechaza una descripción sin su primera línea «Closes #N» o sin el pie de ayuda tal cual. Todas trabajan sobre la rama del PR desacoplada (`pr-branch`), en el clon del agente.

**La norma de lo que publica ronin (#678).** Todo lo que ronin escribe en GitHub (respuestas a comandos, a menciones y a pedidos en un pull request, avisos, previews, hallazgos, issues) sigue una sola norma: primero el resultado y si quien lee tiene que hacer algo, después solo lo que hay que mirar o decidir, sin repetir el detalle que ya está en el diff, el commit o la descripción, sin el proceso interno y corto. Está en `REPLY_STYLE_RULE` (`platform/agents/prompts.ts`), que `agent-task.ts` suma al pedido de toda corrida con acciones; cada skill que publica la cita en vez de tener su propia versión (`test/plugin/reply-style.test.ts` lo comprueba). Lo que arma el código la sigue igual: `/resolve-conflicts` pone el resultado y la verificación en una línea y pliega cómo quedó cada archivo; la preview dice la URL, cuánto dura y cómo bajarla en una línea, sin repetir las instrucciones de `/help`; un comando mal escrito o fuera de lugar se responde en una línea, y la tabla de comandos queda para `/help`.

### 7.2 Usuario mencionable

A diferencia de un GitHub App (cuyo bot user no siempre es confiablemente @mencionable/notificable), `ronin` es una cuenta real — la misma que abre los PRs. Desde #831 no se le pide nada mencionándola: se pide desde el tablero ([Acciones](https://oskr814.github.io/ronin/referencia/acciones/)).

### 8. Idioma

Lo que el agente headless lee como instrucción va en español desde #257: las skills de `plugin/skills/` y los prompts de cada corrida (el `prompts.ts` de cada feature). Quedan en inglés los contratos de salida de `output.ts`, los revisores especializados de la review (`prompts/review-agents`), las reglas compartidas que todavía no pasaron a una skill (`platform/agents/prompts.ts`) y el texto de `templates/tracking-issue.md`. Lo que es comunicación humana (esta doc, `docs/BLOCKING.md`, el cuerpo de los emails de `src/platform/notify/notifier.ts`, los motivos de bloqueo en `apps/api/tick/steps/plan-issue.ts`) se mantiene en español.

### 9. Concurrencia entre múltiples supervisores

Desde #501 (plan B, B2c) el claim vive en el modelo: `works.runner_id`, que escriben `claim` y `release` de `domains/model/writes.ts`. La identidad del runner es `RUNNER_ID` (el usuario de GitHub de quien lo opera, ej. `oskr814`, requerido). Antes el lock era el label `ronin:runner-<runner-id>` con un cache en `.ronin-state.json` y un desempate releyendo los labels, porque `--add-label` no es compare-and-swap.

- **Tomarlo:** en una transacción, con la fila del trabajo bloqueada (`for update`): si no lo tiene nadie, pasa a ser de este runner; si es de otro, se salta. Dos runners que lo intentan a la vez no pueden ganar los dos.
- El **descubrimiento de un spec asignado también reclama de inmediato** (`discoverAssignedSpecs` marca el spec PR `in-progress` apenas lo detecta, antes de mergearlo) — así nunca hay una ventana donde algo exista y esté sin dueño.
- El lock sobre un trabajo se **libera solo cuando deja de trabajarse** (bloqueado, terminado o descartado) — mientras siga en curso o en revisión, el mismo runner lo retiene sin volver a pelear por él en cada tick.

**Descubrimiento duplicado de un spec**: el PR del spec se marca `ronin:in-progress` antes de mergearlo, y `listAssignedSpecPrs` ignora los que ya tienen un label de estado, así que un tick siguiente (del mismo runner o de otro con la misma cuenta) no lo vuelve a tomar. Dos runners que lo lean en el mismo instante, antes de que el label exista, sí podrían crear dos issues: no hay compare-and-swap sobre el PR del spec. Lo que sigue siendo un problema de **proceso humano, no de concurrencia**: si alguien asigna dos PRs que describen el mismo trabajo, se procesan como dos specs distintos — no hay nada en el código que detecte esa duplicación de contenido.

### 10. Primer dry run (2026-07-28)

Corrida real de punta a punta contra `Contoso/contoso` (spec desechable, tarea trivial: agregar un comentario a `README.md` y abrir PR draft). Resultado: el pipeline funcionó — issue creado, plan generado, slice implementada, PR draft abierto, todo autorado como `ValerIA[bot]`/`app/valeria-agent`, checklist reconciliado correctamente. Se limpiaron todos los artefactos (issue, PR, branches, worktrees) después de verificar.

Encontrado y arreglado a partir de esta corrida:

- Los labels no existían en el repo destino y GitHub no los crea al aplicarlos (`--add-label` falla en seco) — `github/labels.ts` ahora los crea con `--force` antes de usarlos (idempotente).
- `discoverNewSpecs` nunca transicionaba el issue de `valeria:ready` a `valeria:in-progress` — el issue hubiera quedado invisible para el supervisor en todo tick posterior.
- **Hallazgo de contención real**: durante `implement-slice`, el prompt le decía al agente "leé el checklist del issue completo" — eso lo exponía a las instrucciones para _otras_ tareas embebidas en `templates/tracking-issue.md` (la sección de Bloqueo), y el agente se auto-aplicó la label `valeria:blocked` por su cuenta, sin que se lo pidiéramos y sin llenar la sección que la propia plantilla exige. Arreglado pasando el título de la slice directo en el prompt en vez de decirle que lea el issue entero, y agregando una instrucción explícita en los cuatro prompts de que la issue/labels son responsabilidad exclusiva del supervisor. Esto no es una garantía — con `bypassPermissions` el agente puede en principio ejecutar cualquier `gh`/`git` que decida — pero reduce la superficie de lo que razonablemente terminaría leyendo y actuando por su cuenta.
- Un PR draft tenía `checksPassing: false` sin que fuera una falla real — la lógica ahora trata `isDraft` como estado de espera normal, no como algo a arreglar.
- Efecto colateral no relacionado con el código: `contoso` tiene integración con Linear, así que cada issue de tracking real va a generar un ticket enlazado automáticamente — no es un bug, pero vale saberlo.

### 11. Exploración: ronin usa la app y propone mejoras

Hasta acá ronin solo reacciona: implementa lo que se le asigna y revisa lo que se le pide. Esta sección le agrega la parte que hace un dev senior o un QA por iniciativa propia: **usar la app, encontrar dónde duele y proponer cómo mejorarlo**, con evidencia y el antes/después. El humano sigue decidiendo qué se hace, igual que en el resto del sistema.

#### 11.1 Principios

- **Autodescubrimiento anclado en tareas.** No hay un archivo de objetivos: definir el objetivo suele traer la solución adentro, y entonces no queda nada por descubrir. Una propuesta tiene que nacer de **fricción observada mientras se completaba una tarea real en la app** (crear un borrador, confirmar, surtir…), no de una opinión estética.
- **La evidencia sale de usar la app, no de leer el código.** El código y el historial de git sirven para decidir _dónde_ mirar (dónde se concentran los fixes, qué cambió hace poco), pero no alcanzan para justificar una propuesta. En la exploración que llevó a este diseño, un análisis estático ("estas pantallas no tienen clases responsive") concluyó que el flujo de pedidos no funcionaba en mobile, y era falso.
- **Acotado por corrida.** La app crece; ronin nunca la prueba entera. Cada corrida explora como máximo N funciones, y la rotación (§11.4) cubre el resto con el tiempo.
- **Lo que ya se decidió no vuelve.** Cada rechazo, con su motivo, queda en la memoria (§11.6) y se tiene en cuenta en las corridas siguientes.

#### 11.2 Correr la app (`app:up`)

Requisito para todo lo demás. Un manifiesto por repo (`ronin.app.json` en la raíz del repo del producto) dice cómo levantar la app en un worktree aislado. Un repo que no puede tenerlo usa el que ronin guarda para él (#925, `appManifest` en la configuración del repo, que edita un administrador en Ajustes): el del repo, si existe, manda entero y nunca se mezclan; el de ronin es el mismo para todas las ramas. Todo lo que lee el manifiesto pasa por `manifestAt` (por commit, en el repo compartido), `manifestIn` (en un checkout) o `repoManifest` (la rama base) de `domains/runtime/manifest.ts`, que caen al de ronin. No se copia al checkout del agente: la corrida lo recibe en el prompt (`platform/agents/stored-manifest.ts`).

- archivo(s) de compose y override generado por ronin para no chocar con el stack de desarrollo de un humano (puertos y `container_name` fijos — p. ej. `web` / `postgres-ecommerce` / 5000 / 5434 en shoppingcart, mismo problema que ya resuelve `DB_PORT` en contoso)
- paso de seed (en shoppingcart los seeds de `Dumps/postgres/` se montan pero no corren solos)
- URL base y healthcheck
- credenciales de prueba por rol — siempre de seed, nunca reales
- viewports: desktop y mobile
- `rerunOn` en cada paso (opcional): globs sobre las rutas del repo (`pnpm-lock.yaml`, `apps/api/src/migrations/**`) que dicen cuándo ese paso tiene que volver a correr si la app ya está arriba y el checkout pasa a otro commit. Una preview (§12) lo usa al actualizarse con un commit nuevo del PR: un `run` vuelve a correr su comando, `compose` corre `compose up -d --build`, `start` reinicia ese proceso y `wait` vuelve a esperar, en el orden del manifiesto. Un paso sin `rerunOn` no se repite, porque los dev servers recompilan solos lo que cambia en el código. Si ningún paso de la app lo declara, ronin no puede saber qué es seguro saltear y reconstruye todo (`stepsToRerun` en `domains/runtime/manifest.ts`). Los globs son los de `path.matchesGlob` de Node: `**` no entra en carpetas que empiezan con punto.

Lo que arranca la app (sus procesos y su stack de compose) queda anotado en `.ronin-app/` dentro del checkout, para que `appDown` lo baje desde otro proceso. Cuando el checkout es del agente (#257: un prototipo, una reproducción o una exploración, donde el agente edita el código con la app corriendo), la app corre distinto (`AppUpOptions.as`):

- **El estado queda fuera del checkout**, en `<worktrees>/.ronin-app/<checkout>`, de root y con permisos 700. Dice qué procesos para ronin y con qué archivo de compose baja el stack, así que el agente no tiene que poder escribirlo. Se borra junto con el checkout (`removeAppState`), nunca antes: con el checkout todavía ahí, el próximo `appDown` leería el estado que el agente hubiera dejado adentro.
- **El código de la app corre como el usuario del checkout** (§7.3): los `run` y los `start` (instalar, compilar, los dev servers), con un entorno armado desde cero (`AGENT_ENV_KEYS`) y sin nada del de ronin. Los dev servers siguen corriendo mientras el agente edita, así que lo que escriba lo corren ellos con sus permisos, no con los de root.
- **Los pasos que usan el stack (`{{compose}}`) corren como ronin**, porque necesitan Docker. Lo que dicen puede venir del agente (un `.env` que dejó en el checkout, un manifiesto que editó) o del head de un PR, así que se acotan (`domains/runtime/confine.ts`):
  - **Pasos:** un paso así es solo `{{compose}} exec [opciones] <servicio> <comando…>`, sin nada de sh. Las comillas se toman literales, cualquier cosa que sh expandiría o correría se rechaza, y se pasa a docker palabra por palabra. De las opciones de `exec`, solo `-T`, `-e`, `-u`, `-w` e `--index`: nada de `--privileged`. Un `start` no puede usar el stack.
  - **El stack:** todo lo que lee o monta tiene que quedar dentro del checkout: los bind mounts, los `env_file` (se leen sin resolver, `--no-env-resolution`, para ver adónde apuntan), los contextos de build y los `secrets`/`configs` de archivo. Los volúmenes son solo suyos y comunes: nada de `external`, `driver_opts` ni otro driver. Ningún servicio puede pedir `privileged`, `cap_add`, `devices`, `security_opt`, `volumes_from` ni los namespaces del host (`pid`, `ipc`, `network_mode`, `userns_mode`, `uts`).
- ronin no corre git en ese checkout.

En cualquier checkout, el de un agente o no, los comandos de la app y el CLI de docker corren con un entorno armado desde cero (`appEnv`: `AGENT_ENV_KEYS` más lo que docker necesita para hablar con su daemon), no con el de ronin menos una lista. Así ni un dev server ni un `${…}` de un compose ven la configuración de ronin.

Siempre contra datos de seed, nunca contra producción. El seed tiene que incluir casos de volumen realista (un pedido de 3 líneas no muestra los problemas de uno de 80). La baja es un `docker compose down --volumes` del proyecto de la app (`appDown` en `domains/runtime/runtime/lifecycle.ts`). Si `app:up` falla, la corrida lo reporta como primer hallazgo en vez de bloquearse.

#### 11.3 Qué se busca: las 7 señales

| #   | Señal                                 | Cómo se observa usando la app                                                                                                                         |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Muchos pasos para completar una tarea | pasos, clicks/taps, pantallas y campos contados al completarla                                                                                        |
| 2   | Idas y vueltas                        | navegación atrás/adelante necesaria para terminar la tarea                                                                                            |
| 3   | Pantalla cargada                      | densidad, elementos fuera de pantalla, scroll excesivo, juicio visual del screenshot                                                                  |
| 4   | Componente con bugs                   | errores de consola, 4xx/5xx, interacciones que fallan — se confirma con un test que lo reproduce (mismo criterio que la Etapa 4 de la review externa) |
| 5   | Mal patrón de UX global               | el mismo problema en N pantallas → una sola propuesta transversal                                                                                     |
| 6   | UI inconsistente                      | la misma acción resuelta distinto en pantallas distintas                                                                                              |
| 7   | UI muerta                             | elementos que parecen interactivos y no hacen nada, rutas placeholder                                                                                 |

Además de **hallazgos** (fricción observada), ronin puede proponer **ideas**: oportunidades de mejorar un flujo ("repetir el último pedido del cliente", "escanear el código de barras al surtir"). Una idea tiene que estar atada a una función explorada en esa corrida, lleva imagen del después obligatoria, va con label propio (`ronin:idea`), tiene tope de 1–2 por corrida y nunca desplaza a un hallazgo con evidencia.

Gravedad, en orden: bug → fricción que bloquea la tarea → fricción que la hace más lenta → inconsistencia → pulido. Si una corrida no encuentra nada de los primeros niveles, publica menos; no rellena el cupo con pulido.

**Analítica real** (Clarity, GA4) queda como fuente de confirmación opcional, no como base: en apps internas con pocos usuarios los números son ruido, y en apps con datos de salud (contoso) no se agrega analítica de terceros.

#### 11.4 Qué se explora en cada corrida

**Inventario de funciones** (`inventory.yml`, §11.6): cada corrida arranca comparando rutas y navegación de la app contra el inventario; lo nuevo se agrega solo, lo eliminado se marca retirado. El equipo puede editarlo para excluir funciones, subirles prioridad o anotar contexto que la app no muestra ("bodega la usa desde el teléfono").

**Selección** de hasta N funciones (p. ej. 3), cada una en desktop y mobile:

1. nueva, nunca explorada
2. cambiada desde su última exploración (`git log` sobre sus archivos desde esa fecha — lo recién mergeado se revisa pronto)
3. marcada `alta` por el equipo
4. la que hace más tiempo que no se explora

**Un cupo por corrida es aleatorio**, ponderado por riesgo (historial de fixes, cantidad de lógica), aunque no le toque por fecha — para encontrar lo que la rotación ordenada tardaría meses en cubrir.

**Charters** (técnica de exploratory testing): a cada función seleccionada se le sortea un ángulo, favoreciendo los que todavía no se le aplicaron, hasta cubrir la matriz función × charter:

| Charter               | Qué hace                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| camino-feliz          | completar la tarea con la menor cantidad de pasos                                                               |
| datos-hostiles        | vacíos, límites, textos largos, caracteres raros que los usuarios sí escriben (acentos, ñ, símbolos), negativos |
| interrupciones        | atrás, recargar, doble envío, red lenta, sesión vencida a mitad del flujo                                       |
| concurrencia          | dos sesiones sobre el mismo registro                                                                            |
| volumen               | registros con muchas líneas o mucho historial                                                                   |
| primera-vez           | usar la app solo con lo que dice la UI, sin conocer el dominio                                                  |
| recorrido-completo    | la función como parte de un flujo de punta a punta                                                              |
| cambio-de-dispositivo | la misma tarea en desktop y mobile, comparando                                                                  |

**Con foco** (#376). Una corrida también puede mirar donde dice una persona, en vez de seguir la selección de arriba (`ExploreFocus` en `domains/explorations/plan.ts`):

- **Funciones elegidas a mano** (_Explorar ahora → Estas funciones_): se exploran esas, en ese orden, con el charter que les sortea `pickCharter` (`planChosen`).
- **Un pedido en palabras:** lo que pide el issue de un `/explore` (título, descripción y comentarios de personas, sin los comandos a ronin, `issueRequest` en `publish.ts`) o el texto de _Explorar ahora_. Un agente de solo lectura, `explore-focus`, lee el pedido con las funciones entre las que elige (todo el inventario, o las elegidas a mano) y devuelve cuáles toca, el charter, el rol y un **encargo** por función. `parseFocusPlan` lo valida. Cada explorador recibe el pedido y su encargo, y el encargo manda sobre el charter. Si el pedido es de algo que el inventario no tiene, y nadie acotó la elección, el agente puede nombrar una función nueva, que se suma al inventario como en un refresco. Si nada encaja, la corrida no levanta la app y dice por qué.

Esto no es un archivo de objetivos (§11.1): el pedido dice _dónde_ mirar, y la propuesta sigue saliendo de usar la app. Cada ficha de una corrida que salió de un issue guarda `origen: <issue>`. Al aprobar el PR (§11.7), el issue de la ficha lo enlaza y ronin comenta en el issue de origen la lista de los issues que quedaron. Asignar un issue sigue siendo implementarlo: para que proponga, se pide `/explore`.

Los datos concretos (cliente, productos, cantidades) también se eligen al azar dentro del seed. **Toda la aleatoriedad usa una semilla registrada en el run y en cada hallazgo**: un bug encontrado al azar que no se puede reproducir no sirve. No se hace monkey testing puro (clicks al azar), salvo como presupuesto chico para detectar crashes sin proponer nada.

#### 11.5 Antes y después: capturas en una rama huérfana

Cada propuesta lleva antes/después. El "antes" son las capturas que el explorador sacó usando la app (hasta 3 por ficha). El "después" se arma preferentemente aplicando un parche borrador en el worktree (sin pushear) y sacando screenshot de la app real, con el design system real; si no es viable, el explorador dibuja la pantalla en HTML y ronin la renderiza a PNG con Playwright, al viewport del hallazgo y sin red.

Las imágenes van a la rama huérfana **`ronin/evidence`** del repo del producto, que no se mergea nunca: un commit por corrida, armado con plumbing de git sobre un índice temporal (sin worktree), en `<app>/<corrida>/<ficha>/antes-N.png|despues.png`. La ficha y el PR las muestran con `<img>` apuntando a `github.com/<repo>/blob/<sha>/…?raw=true`: GitHub no las pasa por su proxy, así que solo las ve quien tiene acceso al repo, y como el link apunta a un commit no se mueve. Se publica de a uno por repo en el runner (el lock `evidence-branch`, §14): GitHub rechaza el push a una rama que se movió desde el fetch, y los workers de un tick pueden publicar todos a la vez. Un push que igual choca con otro hecho desde afuera se rehace sobre lo último, hasta tres veces. Si el push falla, la ficha se escribe igual con las capturas descritas en texto.

**Como el agente** (#257). En la imagen, el checkout de la exploración (`app-<app>`, `ensureAppWorktree`) es un clon con un usuario propio mientras exista (§7.3), que se conserva entre corridas por su `node_modules`, y la app corre como él (§11.2).

- **Los agentes de la exploración** corren sellados y como ese usuario: el inventario, el foco, cada función, el evaluador, el feedback del PR y rehacer un después. Cada uno escribe solo en su directorio de salida, y lo que leen sus navegadores (los logins) va ahí también.
- **El git de ronin:** lo que necesita de la historia del código (qué cambió, el riesgo, el último commit de la app) lo lee del repo compartido en la rama base. La evidencia también se commitea ahí, porque usa un índice temporal y no necesita checkout.
- **Revertir el parche borrador** entre funciones es git del usuario del agente.

Primero se probaron Claude Artifacts (desde una sesión `claude --bg`, porque `claude -p` no tiene la herramienta): solo los veía la cuenta del runner, abrían un segundo canal de comentarios que ronin no lee y eran la parte más frágil del flujo. Se descartaron.

#### 11.6 Memoria en el repo del producto

```
docs/exploration/
├── README.md          # qué es esto y cómo leerlo
├── inventory.yml      # índice: funciones, cobertura y hallazgos
├── knowledge.md       # decisiones del equipo: "ya cubierto", "descartado", con motivo
├── findings/
│   └── F-0007-confirmar-doble-envio.md
└── runs/
    └── 2026-10-14.md  # plan (funciones, charters, semilla) y resumen de la corrida
```

`inventory.yml` — lo único que ronin lee entero en cada corrida:

```yaml
- id: pedidos.confirmar
  nombre: Confirmar pedido
  rutas: [/pedidos/:orderId/confirmar]
  roles: [Sales, Admin]
  archivos: [apps/backoffice/src/modules/pedidos/pages/orders/ConfirmOrderPage.tsx]
  notas: bodega también la usa desde el teléfono
  prioridad: normal # normal | alta | excluida
  cobertura: # charter → última fecha, por viewport
    desktop: { camino-feliz: 2026-10-14, datos-hostiles: 2026-10-21 }
    mobile: { interrupciones: 2026-10-14 }
  hallazgos: [F-0007, F-0012]
```

`findings/F-NNNN-<slug>.md` — una ficha por hallazgo o idea:

```markdown
---
id: F-0007
tipo: hallazgo # hallazgo | idea
funcion: pedidos.confirmar
señal: bug
gravedad: alta
charter: interrupciones
viewport: mobile
semilla: 83121
estado: propuesto # propuesto | aprobado → issue #N | rechazado | resuelto
huella: confirmar|doble-click|pedido-duplicado
revisor: persona # quien la decidió en la review: su usuario de GitHub (rechazo, edición o aprobación)
revisado: 2026-10-20T05:30:00Z
---

Qué pasó, cómo reproducirlo, evidencia (con las capturas del antes) y propuesta (con la del después).
```

- La **huella** es lo que evita repetir: antes de proponer, ronin compara contra las huellas de todas las fichas (incluidas las rechazadas) y `knowledge.md`, leyendo solo el frontmatter.
- `runs/` es para auditoría humana; ronin no lo lee para decidir, así la memoria no crece en tokens con cada corrida.
- Imágenes fuera de la rama principal: viven en `ronin/evidence` (§11.5) y la ficha las enlaza por sha.

#### 11.7 Flujo: un PR rodante

1. Hay **un solo PR de exploración abierto** por repo. Cada corrida commitea en su rama (run + fichas + inventario) y refresca su body, que es el digest. Si no hay ninguno abierto, la corrida abre uno nuevo en `ronin/exploration/<fecha>`.
2. El PR sale **listo para revisar** apenas termina la corrida, sin draft ni corte semanal: el humano revisa y mergea cuando le conviene, y mientras tanto las corridas de las noches siguientes se suman al mismo PR. Uno solo a la vez porque dos PRs abiertos editarían el mismo inventario y no verían los hallazgos del otro al deduplicar.
3. El humano revisa en el PR, comentando sobre las fichas. ronin clasifica cada comentario y aplica el cambio él mismo:
   - **rechazar**: estado `rechazado` + motivo, y el motivo a `knowledge.md`; si la ficha ya tenía issue (las de PRs anteriores a que los issues esperaran a la aprobación), ronin lo cierra como _not planned_ con un comentario con el motivo, una vez commiteado el rechazo;
   - **editar**: nuevo título o propuesta; si la imagen del después está mal, el worker levanta la app, rehace la captura con un cambio borrador y la reemplaza en la ficha;
   - **crear un issue** aparte a partir del comentario;
   - **responder** una pregunta.

   **Desarrollar ya** (#379) no pasa por esa clasificación: un comentario en la ficha que empieza con `Desarrollar ya` lo lee el código (`developNow` en `develop.ts`), no el agente. ronin abre en ese momento el issue de la ficha, asignado a sí mismo y con la clave `ronin-ficha:` de siempre (`ensureFindingIssue`), lo dice en el issue y responde en el hilo. Después marca la ficha `aprobado` con su issue y lo commitea al PR. Si una corrida está escribiendo la rama, el issue sale igual y el resto espera a que termine. Al aprobar el PR, la ficha ya está aprobada y su issue se encuentra por la clave, así que no se abre otro.

   Las mismas decisiones se pueden tomar desde el tablero, que comenta como quien entró (§15.12).

   Un comentario general del PR que menciona a ronin también se aplica: puede cubrir varias fichas a la vez ("los de mobile se resuelven con F-0003"), que se rechazan o corrigen como arriba, y dejar en `knowledge.md` lo que las exploraciones siguientes no deben volver a proponer. Se procesa antes del merge, así que no se abren issues de fichas que ese comentario descartó.

4. Approve + merge (mismo gate que el resto): al ver el PR aprobado, ronin marca como `aprobado` **las fichas que siguen en pie**, les crea su issue, commitea ambos al PR y recién entonces lo mergea (si sigue aprobado), así la base queda con el estado y el número de issue de cada ficha. La corrida siguiente abre el PR nuevo. Cada issue sale **asignado a ronin**, así que entra solo al flujo de `fix-issue` de siempre: aprobar la ficha es la decisión de hacerla. `fix-issue` lo reconoce por la clave `ronin-ficha:` del cuerpo y parte de lo que la ficha ya hizo, sin investigar de cero: confirma el diagnóstico contra el código e implementa la propuesta, con el cambio borrador del después como punto de partida y sin ampliar el alcance. Solo investiga más donde el código contradice la ficha. En el tablero, esa corrida se llama _Resolver issue_. Para no hacer una, se rechaza la ficha antes de aprobar el PR.
5. Ninguna ficha abre issue antes de la aprobación sin que una persona lo pida (con _Desarrollar ya_), ni siquiera un bug de gravedad `bug`. Así una ficha rechazada nunca deja un issue abierto. Los problemas del **entorno de desarrollo** (seed, stubs), que el evaluador marca con `entorno`, siguen el mismo camino.

#### 11.8 Programación nocturna

Sin cron aparte: el tick evalúa `es de noche (la ventana nocturna de Ajustes → Exploración, en su zona horaria) && hay una app de "explore", fuera de "exploreNightlyOff", que todavía no arrancó esta noche → lanzar el worker` (`domains/explorations/schedule.ts`). Una app por vez por repo, y cada una arranca a lo sumo una vez por noche, salga bien o mal: qué noche arrancó cada app queda en `.ronin-state.json` (`nightlyExploration`). Una corrida que se corta no se retoma esa noche; la siguiente vuelve a elegir funciones desde el inventario.

- **Lo urgente primero**: un issue asignado o una mención que llega de noche se procesa antes; la exploración es la prioridad más baja y es interrumpible entre funciones.
- **Presupuesto por noche, no "usar todo"**: la noche aprovecha la ventana de 5 h de Claude que nadie usa, pero el límite **semanal** es compartido con el trabajo de día. Tope de tiempo y modelo de los workers fijos en el código, como en las reviews externas.
- **Sin cuota de Claude** (#382): si un agente de la corrida choca con el límite de uso de la cuenta (el de gasto, el de la sesión de 5 h o el semanal: `AgentQuotaError`), la corrida no arranca más funciones. Lo que ya encontró no se descarta: los candidatos que el evaluador no pudo ver quedan en `exploration-out/pending-<app>.json`, junto a las capturas y los parches de su corrida, y la próxima corrida de la app los evalúa con los suyos, cada uno con su semilla, charter, rol y origen. El archivo de la corrida, la respuesta al `/explore` y _Corridas_ dicen cuántos esperan.
- **Prompt injection desde la app**: el contenido de páginas y datos se trata como dato, con los mismos marcadores `<<<…>>>` que los comentarios.
- **A pedido desde el tablero (#155)**: _Explorar ahora_, en la página de la app (§15.12), lanza el mismo worker sin esperar a la noche. Por defecto cuenta como la corrida de esa noche: guarda en `nightlyExploration` la noche que viene (`upcomingNight`: la que está en curso dentro de la ventana, o si no la próxima que abre), y el tick la salta. Así una corrida de la tarde no suma otra a la noche sobre el mismo límite semanal.
- **El registro de cada corrida** (`domains/explorations/run-log.ts`): el worker escribe `logs/exploration/<owner>-<repo>/<inicio>-<app>.json` al arrancar y lo cierra al terminar. Guarda quién la lanzó (de noche, `/explore` en un issue o el tablero, con el login), la semilla, cada función con su charter, su rol, el motivo y los viewports, las fichas, las descartadas y el error. Si el registro no se puede escribir, la corrida sigue igual. Uno que sigue en `running` cuando el lock del repo ya está libre es de un worker que murió: el tablero lo muestra como cortado.

#### 11.9 Preguntas por Remote Control (retiradas)

Hasta el 2026-10-18, una tarea que terminaba en `RONIN_STATUS: needs-info` abría además una sesión `claude --bg --remote-control` que entrevistaba a quien la abriera y escribía las respuestas en el issue. Se quitó (`REMOTE_INTERVIEWS`, `INTERVIEW_TIMEOUT_HOURS`): no funcionó como se esperaba, y solo la podía abrir la cuenta de Claude del runner. Ahora las preguntas quedan en el issue, el email avisa que las hay (docs/BLOCKING.md) y se responden comentando ahí.

#### 11.10 Etapas

0. ~~Spike: Artifacts desde headless, captura del link de Remote Control, quién puede abrir cada cosa~~ — hecho 2026-10-11 (resultados en §11.5 y §11.9)
1. ~~`app:up` para el backoffice de shoppingcart: manifiesto, override de compose, seed, login por rol, desktop + mobile~~ — hecho
2. ~~`/explore` a pedido (por mención): inventario, charters, hallazgos e ideas, antes/después en `ronin/evidence`, memoria en `docs/exploration/`~~ — hecho
3. ~~Programación nocturna + PR de exploración~~ — hecho
4. ~~Preguntas por Remote Control para `needs-info`~~ — hecho, y retirado el 2026-10-18 (§11.9)
5. ~~`/spec`: de un pedido en bruto (o una propuesta aprobada) a un PR draft de spec~~ — hecho; desde #772, una conversación en el tablero (§1.0)

Pendiente: calibrar la calidad de las propuestas con varias corridas a mano (ver "Estado actual").

Piloto: el backoffice de shoppingcart (herramienta interna, se levanta entero con stubs de sus servicios externos, usuarios con el mismo rol `Sales` pero dos usos distintos — vendedores en desktop y bodega en el teléfono). El mecanismo se evalúa por la calidad de lo que encuentra: ¿detecta lo que el equipo ya sabía?, ¿encuentra algo nuevo?, ¿cuántas propuestas se descartan?

#### 11.11 Menciones en un issue sin asignar

**Nada se pide en un comentario de GitHub (#831).** ronin no lee menciones ni comandos: lo que se le pide va por el tablero, como una fila de `commands` (`platform/commands/`), y los flujos la leen como antes leían el comentario (`tableroMentions` en un PR, `tableroIssueCommands` en un issue). En un issue que ronin todavía no está trabajando, el tablero pide un spike, un spec, un prototipo o una exploración (`develop/spike.ts`, `findIssueCommands`). Para que lo implemente, se le delega el issue. Siguen las reviews que piden cambios, los comentarios en las fichas de un PR de exploración y `ronin:blocked` a mano. El pie de los PRs de ronin solo enlaza su ficha en el tablero (`withDashboardFooter`).

**`/prototype <app> [qué mostrar]`**, o _Prototipar_ en el tablero (un comando `prototype` que el flujo de comandos de issue lee como si estuviera escrito en el issue, como `/spike`). Volvió después de #323 con el motor del portal: el tick lo encuentra con los demás comandos de issue y lanza un worker aparte (`domains/spec/issue-prototype-worker.ts`, job `prototype-launch`, sin cupo), que espera el turno de prototipos del repo, el mismo de los del portal. `runIssuePrototype` (`domains/spec/issue-prototype.ts`) corre `makePrototype` con la tarea `issue-prototype`: la skill `prototype`, sellada como la del portal, con el título y la descripción del issue y lo escrito después de la app como datos, y la bitácora de la app. Las capturas que valen (`distinctPairs`: sin pares repetidos ni sin cambios) van a `ronin/evidence` (§11.5) y la respuesta es un comentario en el issue: el mensaje, el antes y el después, lo que hay que decidir y el diff del borrador, plegados. Pedido en GitHub, responde al comentario; desde el tablero, comenta en el issue diciendo quién lo pidió y deja lo mismo en el comando, que se ve en el historial del ítem. Si falla, lo dice donde se pidió (un pedido del tablero no comenta el error en el issue). No queda rama ni PR.

La app levantada con un navegador por rol y viewport la usan también el portal (§16.4) y los prototipos de issue (los de un spec, desde #931, son una página HTML sin levantar la app: §1.0): `runOnApp` en `domains/runtime/app-run.ts` levanta la app desde la rama base en un worktree propio con una instancia de compose propia, corre el agente y le pasa al que llama lo que dejó. Después tira el worktree, así que no queda rama ni PR. `makePrototype` (`domains/runtime/prototype.ts`) le suma el antes, el cambio borrador y el después; lo que el agente aprendió de la app lo lee la bitácora (`parseLearned`), no el motor. El worker espera su turno en el presupuesto de apps en lugar de descartar el pedido.

**El presupuesto de apps** (#898, parte 4, `domains/runtime/budget.ts`): en toda la instalación hay a lo sumo `apps.maxUp` apps arriba a la vez (Ajustes → Previews, 4 por defecto), de todas las clases: previews, prototipos, reproducciones y exploraciones (también el después que se rehace). Las previews van primero: una nunca espera, y para entrar pausa la preview más vieja que estorba (§12), nunca otra cosa. Un prototipo, una reproducción o una exploración espera su turno (`takeAppTurn`, `withAppTurn`) hasta que las previews arriba (`pr_previews`) y los turnos tomados dejan lugar, y lo tiene hasta bajar su app. Cada turno es una fila de `locks` (scope `apps`, `app-<i>`) con el lease que su proceso renueva: la de un proceso que murió se libera sola. Contar y tomar van bajo otro lock (`turn`), así dos que esperan no toman el último lugar juntos. Pasadas 3 horas sin turno, se rinde: el pedido o el prototipo falla diciéndolo, y se puede volver a pedir. Reemplazó al lock de un prototipo a la vez por repo (`.prototype.lock`). Como una preview pausada vuelve a pedido y vence sola (`preview.ttlMinutes`), lo que espera no espera más que eso.

En la imagen, el checkout es un clon con un usuario propio, que se devuelve cuando se tira (#257, §7.3). Los pedidos llegan por el portal, de cualquiera, así que:

- **La app** corre como ese usuario (§11.2).
- **El agente** corre sellado y como él: escribe solo en su clon y en su directorio de salida.
- **Lo que lee** va en ese mismo directorio: los logins de sus navegadores (copias de los de la app) y las imágenes del pedido.
- **Los tests** de una reproducción llegan al stack con `app.exec` (`oneOff`, el `compose run --rm` de antes).
- **El diff** del borrador lo saca ronin con git del usuario del agente, nunca con el suyo.

### 12. Previews por PR en la tailnet (`/preview`)

Para probar un PR sin entrar al server, armar el worktree y levantar la app a mano. _Levantar la preview_ en un PR (no fork), desde el tablero, hace eso mismo con el código del head del PR y responde con una URL de la tailnet y los usuarios de seed. La app es opcional cuando el manifiesto define una sola, o cuando el PR cambia archivos en la carpeta (`path`) de una sola de sus apps (`appsTouched`): un cambio en `apps/backoffice` y `packages/ui` es del backoffice. Una app con `path` en la raíz no cuenta, porque las tocaría todas.

- **Qué manifiesto.** El `ronin.app.json` (§11.2) de la rama base del PR, salvo que el PR lo modifique: en ese caso, el del PR. Si ninguno lo tiene, el que ronin guarda para el repo. Un PR que salió de la base antes de un arreglo al manifiesto (como #367 de contoso, de antes de `ALLOWED_DEV_ORIGINS`) levantaría la app rota, y ronin no pone al día sus propios PRs con la base.
- **Dónde corre.** Un worker aparte (`domains/previews/worker.ts`), como el de exploración: levantar la app tarda minutos y no puede retener el tick. El comando se intercepta en `findUnprocessedMentions`, así que nunca llega a la review ni a fix-comments. El comando queda como procesado al lanzar el worker, y el worker contesta en el mismo lugar del comentario. Hay un lock por PR, así que dos `/preview` seguidos no se pisan.
- **Aislamiento.** La app corre en el taller del PR (#898, parte 4, §7.3): el clon donde ronin lo trabaja, con sus dependencias ya instaladas, en la rama como la tiene `origin`. Mientras una corrida trabaja en él, la preview queda en el commit en que está, y se pone al día cuando la corrida sube. Proyecto compose `ronin-app-<repo>-<app>-pr-<n>`, que corre al lado del de exploración y del de otros PRs. Los puertos siguen en `127.0.0.1`.
- **Su estado** está en `pr_previews` (una fila por PR mientras tiene preview: `up` o `paused`, el taller y su `PreviewState`). Una preview bajada no tiene fila.
- **Como el agente** (#257). En la imagen, el taller es un clon con un usuario propio, y la app corre como él (§11.2: su estado queda fuera del checkout). Una sesión en vivo toma el lock del taller mientras dura, así que ninguna corrida lo mueve debajo de ella; si una corrida lo tiene, la sesión no abre.
  - **Git:** ronin no corre git en ese checkout. Lo que necesita de los commits del PR (el merge-base, el diff, el `ronin.app.json` del head, los seeds) lo lee del repo compartido, por SHA. Mover el checkout a otro commit, o limpiarlo después de los agentes, es git del usuario del agente.
  - **Los agentes de la preview** (el catálogo, si alcanzan los seeds, los datos, el delta) corren sellados, como ese usuario. Cada uno escribe solo en un directorio de salida propio (`preview-out/`), del que ronin toma lo que guarda. Los que tocan la base llegan al stack solo con `app.exec`.
  - **Migración:** lo que queda de una preview de antes del taller (`preview-pr-<n>`, con su `preview.json`) lo baja el sweep, con su checkout.
- **Publicación.** `tailscale serve --https=<puerto público>` → `http://127.0.0.1:<puerto local>`, solo en la tailnet, nunca `funnel`. Se publica el puerto del `baseUrl` más los que la página usa (ver abajo).
- **Un nodo propio.** Las previews se publican en un nodo de Tailscale aparte del tablero: en Docker, el sidecar `tailscale-previews` (`<TS_HOSTNAME>-previews`), que comparte la red del sidecar del tablero (la de `net`), donde los dev servers escuchan en `127.0.0.1`. ronin le habla por su socket (`TAILSCALE_PREVIEWS_SOCKET`, `tailscale --socket=…`); el tablero sigue en el nodo principal. Una preview corre el código de un PR, y en el mismo host que el tablero recibiría las cookies que el navegador tiene para él (las cookies no se separan por puerto) y podría dejarle otras. En otro host, no. Sin `TAILSCALE_PREVIEWS_SOCKET` (un runner instalado a mano), las previews se publican en el nodo de la máquina, como antes, y el log lo avisa una vez: funciona, pero es la opción menos segura.
- **En modo personal** (#596) no hay tailnet. El proceso de ronin publica cada puerto con un proxy TCP propio (`domains/previews/local-publisher.ts`), del rango `PREVIEW_PORT_RANGE` al puerto local de la app, y `compose.local.yml` publica ese rango solo en el `127.0.0.1` de la máquina (`RONIN_PREVIEW_PORTS`, `20000-20009`). La URL es `http://preview.localhost:<puerto>`: un host aparte del tablero, por lo mismo que el nodo propio. El navegador lleva `*.localhost` a la máquina y lo trata como contexto seguro.
  - **El worker no sostiene el proxy:** termina cuando la preview está arriba. Escribe los puertos en `pr_previews`, y el proceso de ronin abre y cierra sus listeners para que coincidan con los estados, cada segundo. `servePort` espera a que el puerto escuche, hasta 15 s; `unservePort` no hace nada, porque el listener se cierra solo cuando el estado se va.
  - **Al reiniciar,** sus procesos murieron con el contenedor. Antes de arrancar la cola, ronin pausa las previews que estaban arriba (`stopLeftoverPreviews`): se detiene su stack de Docker y quedan sus datos, para volver con `/preview`.
  - **Cuántas a la vez:** las del ajuste de Ajustes → Previews, 2 por repo si no se cambia, como con servidor. Al vencer no comenta en el PR, que es del dev: se ve en el tablero. Las actualizaciones las dispara la sonda de cada repo (`platform/integrations/github/probe.ts`), en vez del webhook `synchronize`.
- **La política de la tailnet.** Los puertos públicos salen de un rango fijo, `PREVIEW_PORT_RANGE` (por defecto 20000-20999). A alguien de afuera la política le abre ese rango, y solo en el nodo de las previews, con su propio tag; al nodo del tablero llega solo el equipo:

  ```json
  { "src": ["persona@gmail.com"], "dst": ["tag:ronin-previews"], "ip": ["tcp:20000-20999"] },
  { "src": ["group:equipo"], "dst": ["tag:ronin", "tag:ronin-previews"], "ip": ["*"] }
  ```

  El rango queda fuera del rango efímero del kernel (32768-60999), porque ahí caen los puertos aleatorios de Docker. Por ejemplo, los Postgres de las slices se publican en `0.0.0.0:<efímero>`. Si un rango abierto a externos se solapara con el efímero, cualquiera de esos podría quedar adentro. Cada puerto se reserva con un archivo exclusivo en `.preview-reservations/ports/` (`O_EXCL`, compartido por todos los repos y workers), así que dos previews nunca toman el mismo. Un puerto en el que ya escucha otro proceso se saltea. Una reserva cuyo worktree ya no existe se reclama. Una preview pausada conserva sus puertos: vuelve en la misma URL.

- **Arriba, pausada o abajo** (#898, parte 4). Pausar (`pausePreview`) despublica sus puertos, detiene sus procesos y su stack (`appPause`: `compose stop`, sin borrar contenedores ni volúmenes) y la deja `paused`, con cuándo y por qué (`ttl`, `limit` o `restart`). Volver (`resumePreview`, un `/preview` sobre una pausada sin un texto distinto) es actualizarla al head: el taller va a la rama de `origin`, el stack y los procesos arrancan otra vez (`stepsToResume`: los pasos `compose`, `start` y `wait`, más los que pide el `rerunOn` de los commits nuevos) y los datos se completan como en una actualización. Si no se puede en el lugar (ver _De cero_), se levanta de cero. Bajarla (`/preview stop`, el PR cerrado) borra sus datos y su fila.
- **Límite** (Ajustes → Previews): previews arriba a la vez por workspace (por defecto 2) y en toda la instalación (por defecto 4), sin importar la app ni el repo. Una pausada no cuenta. Una preview nueva o que vuelve nunca espera ni se rechaza: antes de levantarla, ronin pausa la más vieja arriba que estorba (`inTheWay`, `makeRoom`), primero en su workspace y después en cualquiera, con el límite de toda la instalación igual al presupuesto de apps (§11.11), en el que las previews van primero, y el PR pausado lo dice en un comentario. Una cuyo worker está ocupado no se pausa, y el límite cede un momento.
- **Lo que llama el navegador.** Un frontend que le pega a `http://127.0.0.1:<api>` no funciona desde otra máquina. Lo resuelve el boot, sin tocar el manifiesto: toda URL `http://127.0.0.1:{{…}}` o `http://localhost:{{…}}` en el `env` de un paso `start` se rinde como la URL pública de ese puerto (`https://<host>.ts.net:<puerto>`), y el puerto se publica (`publicizeTemplate`). Los pasos `run`/`wait` quedan en loopback, porque hablan con la app desde el host y corren antes de que haya nada publicado. Fuera de una preview, la URL pública es la misma de loopback, así que la exploración no cambia. Para lo que esa regla no cubre, el manifiesto puede usar `{{public.ports.<servicio>.<puerto>}}` o `{{public.port.<nombre>}}` explícitos, y `{{publicHost}}` para un dev server que valida el header `Host` (Vite ≥5.4.12: `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`). Al revés, `{{local.port.<nombre>}}` y `{{local.ports.…}}` dejan en loopback una URL que llama el servidor de la app y no el navegador (la API de una server action de Next.js): desde el contenedor del runner, la URL de la tailnet no se alcanza, porque Tailscale corre en modo userspace.
- **Se baja con el PR.** `sweepPreviews` corre en cada tick: si hay previews cuyo PR ya no está abierto, despublica los puertos y baja la app con sus datos; el taller lo borra después su propio barrido. Con `pull_request.closed` arranca un handler (§14) que barre previews y worktrees, así que esto pasa apenas se mergea o se cierra el PR. Lo mismo vale para el worktree de la slice mergeada (`sweepOrphanedWorktrees`) y para el retarget del stack. `/preview stop` la baja antes.
- **Vencimiento.** Una preview que nadie bajó tampoco retiene su stack y su lugar para siempre en un PR que sigue abierto: pasado lo que vive una preview (Ajustes → Previews, por defecto 60 minutos) desde que se levantó o volvió (`startedAt`), `sweepPreviews` la pausa, con sus datos, y comenta en el PR que `/preview` la trae de vuelta. Un `/preview` nuevo empieza la cuenta de nuevo; una actualización por un commit nuevo, no (ver abajo). Como el sweep corre en cada tick, se pausa dentro del intervalo del cron después de vencer. Una preview sin `startedAt` lo recibe del primer sweep, y la cuenta arranca ahí. Con 0 no vence.
- **Datos para probar el PR.** Los seeds base casi nunca alcanzan para lo que cambia un PR (el #818 necesitaba un cliente con más de 12 catálogos, algunos vencidos). **El script del PR primero** (#898, parte 5b, `domains/previews/preview/script.ts`): el agente que escribió el código deja en _Cómo probar_ un bloque `sql` que inserta sus _Datos_ sobre el seed base, encabezado por dónde corre (`-- servicio:` y `-- comando:`, los de los pasos de seed del manifiesto). La preview lo corre tal cual, en una sola llamada a `app.exec`, sin agente ni catálogo, y responde con los _Datos_ de _Cómo probar_. El comando tiene que ser un cliente SQL (`psql`, `mysql`, `mariadb`, `sqlite3`) con argumentos simples, sin shell: viene de la descripción de un PR y corre en el contenedor de la app, como el código del PR. Si no hay script, si la persona pidió algo más después del comando, o si el script falla, sigue el agente de abajo, y si falló recibe su salida para corregirlo en vez de empezar de cero. Como corre en una transacción, un script que falla no deja nada a medias. Sin script, con la app arriba y publicada, y la URL ya entregada (#898, parte 5: `startPreview` devuelve el resultado apenas la app responde, con `pendingData`, y el worker contesta con la URL antes de preparar los datos y otra vez cuando están), una tarea de agente (`prepare-preview-data`, sonnet con esfuerzo medio por defecto) corre en el taller de la preview. Mientras tanto la app se abre con los seeds base, y el tablero lo dice. Deja lo que pide el _Cómo probar_ de la descripción (#193), sus datos y lo que necesitan sus pasos, sin deducir por su cuenta qué más haría falta, más lo que se haya escrito después del comando (`/preview un cliente con 40 catálogos`). El diff contra la base lo lee para ver cómo crear esos datos, y para deducirlos solo si el PR no trae _Cómo probar_ (uno viejo, o uno que escribió una persona). El trabajo es insertar unos registros: un solo script SQL en una transacción, que el agente escribe en su carpeta y corre por el stack con `app.exec --stdin-file`, copiando la forma de filas del seed (`INSERT … SELECT`) para que las claves y lo que la app calcula queden bien, y que termina con las consultas que lo comprueban. La API (un script con el login y los `curl` juntos) solo para lo que el SQL no deja coherente: una contraseña con hash, un efecto fuera de la base. La meta son entre 4 y 6 llamadas: en las 30 preparaciones de antes, la mediana era de 12 llamadas y unos 3,6 s cada una, y la mayor parte del tiempo se iba en leer controladores para usar la API y en corregir scripts con comillas. Responde con su JSON como último mensaje, sin escribir un archivo. Si el cambio está detrás de un feature flag u otro interruptor (por tenant, por usuario, de configuración), lo deja encendido para los usuarios de seed aunque los pasos arranquen con él apagado: quien abre la preview quiere ver el cambio (el #516 de contoso arrancó apagado y se veía igual). La respuesta dice cómo apagarlo. Un interruptor que solo vive en el entorno o en la configuración (una variable, un `.env`) no es un dato: no lo toca, y lo anota en lo que no pudo preparar. Por lo mismo, nunca da por suficientes los seeds si el flag no está encendido en ellos. Después verifica leyendo de vuelta todo lo que dejó, con el flag incluido, como lo lee la app. La respuesta con la URL lista lo que quedó listo y dónde encontrarlo, y lo que no pudo preparar. Si falla, la preview se entrega igual, con un aviso. No toca código: al terminar, ronin devuelve el taller a la rama del PR, si ninguna corrida trabaja en él. Se apaga en Ajustes → Previews (_Preparar los datos_).
- **Catálogo de los seeds base (#202).** Para no redescubrir la base en cada preview, ronin guarda qué trae la app recién sembrada y lo reusa:
  - **El hash.** Con la app arriba, ronin calcula un hash de lo que define los datos base en el commit de la preview: los archivos de seed y de migraciones (sus blobs en `git ls-tree`) y los pasos `run` del manifiesto. Los archivos los declara `seedPaths` en la app del manifiesto (rutas a directorios o archivos, p. ej. `["db/seeds", "db/migrations"]`). Si no lo declara, entra todo archivo bajo un directorio `seeds`, `migrations`, `dumps` o `fixtures`, o con `seed` en el nombre. Que sobre solo cuesta un catálogo de más cada tanto.
  - **Dónde vive.** En `SEED_CATALOG_DATA_DIR` (por defecto `seed-catalog-data/`, fuera de git): `<repo>/<app>/<hash>.yaml`. Nunca en el repo del producto, porque nombra clientes y usuarios del seed y lo mantiene ronin solo. No hace falta respaldarlo: se regenera.
  - **Quién lo escribe.** Si no hay catálogo para ese hash, una tarea de agente (`preview-seed-catalog`, sonnet por defecto) lo escribe antes que nada: recorre los seeds, las migraciones y la base recién sembrada, sin escribir en ella, y anota por entidad su tabla, cuántos registros hay, los casos que cubren (estados, roles, vencidos, relaciones), cómo encontrarlos en la app y cómo insertar más por SQL (las columnas obligatorias, las relaciones y lo que la app calcula al guardar). Bloquea a la preview que lo dispara, que tarda más esa vez: en paralelo, el agente que prepara los datos cambiaría la base mientras se cataloga. Las previews siguientes con el mismo hash lo leen sin explorar. Si falla, la preview prepara los datos como sin catálogo. Como solo lo leen agentes, un YAML que no se puede parsear se guarda igual si tiene entidades al primer nivel: antes se descartaba, y el catálogo se volvía a escribir en cada preview.
  - **Si alcanzan.** `prepare-preview-data` recibe el catálogo y decide primero si los seeds base ya alcanzan. Ante la duda, no alcanzan. Si alcanzan, no prepara nada: lista en `usar` los registros del seed con los que probarlo, y la respuesta dice "No hizo falta preparar datos". Si no alcanzan, crea solo lo que falta. Antes lo decidía un paso previo con un modelo chico (`preview-data-triage`), pero tardaba unos 17 s y dijo que alcanzaban una vez en 18 previews, así que se quitó.
  - **El tiempo son los turnos.** Una preparación tardaba entre 30 s y 3 min, unos 3,6 s por llamada y una sola consulta por llamada. La skill pide agrupar: varias consultas en un `app.exec`, todo lo que se crea en un solo script, y las lecturas independientes en paralelo.
  - **Si no cuadra.** Los agentes confían en el catálogo. Si alguien nota que dice algo que la base no tiene, abre un issue para revisarlo, y borrar el archivo hace que la próxima preview lo regenere.
- **Commits nuevos (#204).** La preview sigue al PR: un commit nuevo (ronin aplicando un pedido, o el push de quien sea) la mueve sin que nadie lo pida.
  - **Disparo.** `pull_request.synchronize` suma el flujo `previews`. El handler (§14) lanza el worker con la acción `update` (`launchPreviewUpdates`) antes de esperar ningún recurso, porque el push suele venir del job del issue de ronin, que todavía tiene el issue tomado. Un PR sin preview arriba (una pausada se pone al día al volver) o con su worker ocupado se saltea. El sweep queda de respaldo: si ve una preview en un SHA que no es el head del PR, lanza la actualización.
  - **En el lugar** (`updatePreview`, `planInPlaceUpdate`). La preview corre desde el taller del PR, así que los dev servers ya muestran lo que hay en él: seguir al PR es solo volver a correr lo que el código no hace solo. El worker trae el taller a la rama de `origin` (si una corrida trabaja en él, o el compañero tiene cambios sin subir, la preview queda donde está, con el manifiesto con que se levantó, porque su commit puede existir solo en el taller) y calcula los archivos que cambiaron entre el SHA de la preview y el nuevo (`git diff --name-only`, que sirve también después de un force-push, porque el commit viejo sigue en el repo). Después vuelve a correr solo los pasos cuyo `rerunOn` (§11.2) toca alguno de esos archivos (`appRerun` en `domains/runtime/runtime/lifecycle.ts`), con los puertos y el stack de compose del `appUp` original. La URL, los puertos, la base y su cupo se conservan.
  - **Nunca de cero sola (#919).** Levantarla de cero borra la base y la sesión de quien la prueba, así que una actualización no lo hace. Cuando no se puede en el lugar, la preview queda como está y guarda el commit que no siguió y por qué (`held`):
    - cambió el `ronin.app.json` que se usa (el del PR o el de la base, ver arriba; ronin guarda el de la preview en `.ronin-app/preview-manifest.json`);
    - cambió un archivo de compose de la app, porque `appUp` lo resolvió una sola vez al levantar;
    - ningún paso de la app declara `rerunOn`;
    - falló algún paso.

    El sweep no vuelve a intentar ese commit, solo uno más nuevo, que si se puede seguir borra `held`. La pestaña Preview dice por qué no siguió, y **Levantar de cero la preview** en Acciones (un `/preview` con la preview arriba) la deja al día.

  - **Los datos.** Con _Preparar los datos_ prendido, después de una actualización en el lugar una tarea barata (`preview-data-delta`, haiku por defecto) lee el diff entre el commit viejo y el nuevo, el PR y lo que dejó la preparación anterior (`.ronin-app/preview-data.json`), y decide si los commits nuevos cambian lo que hay que probar. Si lo cambian, `prepare-preview-data` corre solo sobre ese diff, a partir de los datos que ya están y sin borrar nada, y lo que agrega se suma a `preview-data.json` para la próxima. Mientras tanto el tablero muestra "preparando datos". Si la preparación anterior falló o no corrió, no hay sobre qué construir y no pregunta nada. Si la decisión falla, quedan los datos que había. El catálogo de seeds no corre al actualizar: la base ya no es la de los seeds, y la decisión ya la tomó `preview-data-delta`.
  - **Aviso.** Deja un comentario corto en el PR cuando volvió a correr algún paso (los dos commits y cuáles), cuando completó datos (qué quedó listo, o por qué los que había siguen sirviendo) o cuando no pudo seguir un commit (por qué). Si los dev servers tomaron el cambio solos, no dice nada. No hay un estado de «actualizando»: el tablero muestra el SHA de la preview y, si lo hay, el commit que no siguió.
  - **Dos pushes seguidos.** El segundo encuentra el lock del worker tomado y no lanza otro. Al terminar, el worker vuelve a leer el head del PR y, si se movió, hace una pasada más, hasta 3. Lo que quede atrás lo toma el sweep.
  - **Vencimiento.** Una actualización, en el lugar o de cero, no reinicia la cuenta de su vencimiento: sigue desde que la preview se levantó por primera vez (`startedAt`).
  - **`/preview` a mano** sigue levantando todo de cero. Es la salida cuando algo quedó raro.
- **El chat sobre la preview (#752; sobre el compañero del PR desde #898, parte 6b; con toda preview arriba desde la parte 6c).** La URL de la preview, abierta desde el tablero, trae un chat encima de la aplicación; ahí se piden cambios que hace el compañero del PR en su taller, como los que se piden desde el tablero (§ el compañero de un PR, parte 6), y el dev server los recarga. No hay sesión que abrir ni cerrar: el chat vive con la preview (`domains/previews/live-edit/`).
  - **Su proceso** (`daemon.ts`), uno por preview arriba. Lo arranca `launch.ts` (`ensurePreviewChat`): el worker de la preview al entregar la URL, y el sweep de cada tick para toda preview arriba que no lo tenga. Cada uno es una fila de `live_sessions` (dueño `ronin`, a lo sumo una sin cerrar por preview) y su worker (`worker.ts`) lo arranca como proceso de una aplicación (`RONIN_APP_PROCESS`): el drain del runner no lo espera, y se va con un despliegue del runner, como los dev servers. Cada minuto dice que sigue vivo (`active_at`, sin avisarle al tablero); uno que lleva tres minutos callado se cierra como perdido (`closeStaleSessions`) y el sweep arranca otro. Uno que no pudo arrancar (un PR de un fork) no se reintenta por media hora. No toma el lock de la preview: la preview pasa a commits nuevos debajo de él. Cada 10 s mira el estado de la preview: si se pausó o se bajó, el chat lo dice y el proceso se va; si se levantó de cero, el proxy sigue a la aplicación a su puerto nuevo y vuelve a ponerse delante.
  - **El relé** (`relay.ts`). Lo que se pide va a `pr_changes` como un cambio más, a nombre de quien lo pide, con la página en la que estaba y el elemento que señaló (`page`, `pick`, 0067), y se lanza el compañero si no está arriba; **Deshacer**, **Enviar** y **Descartar** son sus acciones (`pr_change_actions`). El chat muestra los cambios de la ronda (desde los últimos enviados, descartados o apartados), leídos de la base cada 2 s, y mientras está arriba dice que alguien mira el PR (`watched_at`), así que el compañero sigue arriba. Las reglas son las del compañero: una persona a la vez con cambios sin enviar (el chat se lo dice a los demás) y una hora sin tocarlos los aparta a `<rama>-vivo`. Un pedido o una acción vuelve a contar la hora de la preview desde ahí (`keepPreviewUp`, a lo sumo una vez por minuto): no se pausa mientras alguien trabaja en ella.
  - **El proxy** (`proxy.ts`). El primer puerto público de la preview apunta a un proxy HTTP del proceso del chat en vez de a la aplicación (`pointPreviewAt`: `tailscale serve` de nuevo, o `liveProxy` en su estado para el publicador local). Todo pasa a la aplicación como llegó, el websocket del hot reload incluido. `/__ronin/enter?t=…` gasta un enlace de un solo uso que hace la API (`live_tokens`, su hash, 10 minutos; `GET /api/live/<id>/enter`) y deja una cookie HttpOnly del chat, que el proxy saca de toda petición antes de pasarla. El enlace dice quién es y si pide cambios: quien tiene el permiso de acciones en el repositorio los pide, el resto mira. Con la cookie, las páginas HTML de la aplicación reciben `loader.js`, que pone el chat (`apps/live`, servido bajo `/__ronin/`) en un iframe y deja señalar un elemento. Sin ella, la preview es la de siempre. Los `POST` del chat piden la cabecera `X-Ronin-Live`, que un formulario de otro sitio no puede poner. El código de la aplicación corre en el mismo origen que el chat: puede llamar a su API con la cookie de quien la mira. Es el código del pull request que esa misma persona está cambiando.
  - **Lo que quedó de las sesiones de antes.** Una sesión en vivo de antes de 6b que se cerró sin finalizar dejó sus cambios en `<rama>-vivo` (`live_sessions.leftover_*`, 0048). El snapshot lo trae en `PreviewView.kept` y la pestaña Preview lo muestra hasta que su dueño lo **aplica** (`POST /api/live/<id>/kept/apply`, `kept.ts`: si el PR sigue en el commit del que salieron, un commit con el mismo árbol, empujado con lease) o lo **descarta** (se borra la rama; también un administrador).
  - **En el tablero.** El snapshot trae el chat de la preview (`PreviewView.live`), y la URL de la pestaña Preview entra por él (`/api/live/<id>/enter`). Los cambios están en _Cambios pedidos a ronin_, en la pestaña Preview y en _Archivos_.

### 13. Auto-merge por PR (`/auto-merge`, label `ronin:auto-merge`)

Lo mismo que el auto-merge de GitHub, que es de los planes pagos: el PR se mergea solo apenas está aprobado y con los checks en verde, sin que alguien tenga que volver a apretar el botón.

- **El label es el estado.** `ronin:auto-merge` en el PR significa "mergealo cuando se pueda". _Activar el auto-merge_ en el tablero lo pone y _Desactivar_ lo saca (`setAutoMerge`, `items/actions/ask.ts`), y contesta en el pedido lo que falta para el merge. También se puede poner o sacar a mano. Si el PR ya tiene conflictos, no lo activa y explica por qué.
- **Cuándo mergea.** `sweepAutoMerge` corre en cada tick, antes de los flujos, así que un merge no espera detrás de una review larga. Lee todos los PRs abiertos con un solo `gh pr list` y mergea los que tienen el label y cumplen todo esto:
  - no es draft;
  - `reviewDecision` es `APPROVED`, que exige que el repo pida reviews en la protección de la rama;
  - los checks terminaron y ninguno falló (el mismo criterio que `checksPassing`, así que un PR sin ningún check espera);
  - GitHub lo da por mergeable;
  - su base no es la rama de otro PR abierto. Un PR de un stack espera a que se mergee el de abajo, para no terminar mergeado en esa rama en vez de en la raíz;
  - si es un PR de slice: la review interna (#194, abajo) terminó sobre su commit de punta, y su descripción no tiene preguntas en `## Preguntas` (`openQuestions`, `platform/github/pr-body.ts`).

  Mergea con `mergePullRequest`, que vuelve a exigir la aprobación y reacomoda los PRs que dependían de la rama mergeada. Mientras espera, solo lo anota en el log. En el PR comenta únicamente el merge o la desactivación.

- **Cuándo se desactiva.** Igual que en GitHub: si el PR tiene conflictos con su base, o si el merge falla. ronin saca el label y comenta el motivo, así no lo reintenta en cada tick. Para volver a activarlo hay que pedir otra vez `/auto-merge`.
- **Por defecto en las slices.** Cada PR de slice (rama `ronin/<issue>/slice-N`) recibe el label la primera vez que el barrido lo ve abierto (`labelNewSlicePrs`), también con el webhook del PR recién abierto. Aprobarlo es entonces pedir el merge. Lo pone una sola vez: los que ya lo recibieron quedan en el estado local (`autoMergeDefaulted`), así que sacarlo a mano o con `/auto-merge off` es definitivo. Un PR que ya nace con conflictos no lo recibe, igual que con el comando. La primera vez que corre solo anota los PRs abiertos, para que activarlo no mergee lo que ya esperaba review. Los PRs del spec y de exploración no lo llevan, porque tienen su propio merge (§1, §11.7). Se apaga por repo con `"autoMerge": false` en la configuración del repo, que se cambia desde _Ajustes → Workspaces → el repositorio → Merge_ (§19.6). También lo pone en el PR de un pedido del portal que la persona aprobó (§16.5). En todos los casos tiene que aprobarlo un dev.
- **Rapidez.** Arranca un handler (§14) cuando se pone el label (`pull_request.labeled`, solo con `ronin:auto-merge`), cuando termina el CI de un PR (`check_suite.completed`), con una aprobación (`pull_request_review.submitted`), cuando se mergea el PR de abajo del stack y cuando termina bien la review interna de una slice: su status (`ronin/review`) no despierta ningún webhook, y el paso de auto-merge de ese evento ya corrió antes que ella. Así el merge sale casi en el momento, sin esperar al cron ni a que termine otro trabajo. `check_suite` hay que sumarlo a los webhooks ya creados volviendo a correr `scripts/init-webhooks.sh`.

- **La review interna de los PRs de ronin (#194).** Todo el código de un PR de slice lo escribió la IA, así que antes de que una persona lo revise pasa por la misma review que ronin hace a los PRs de las personas (§4), sin publicar nada (`domains/review/internal.ts`). Corre en `processSlicePr`, en el PR del fondo, cuando el CI está en verde sobre un commit de punta que todavía no revisó, esté aprobado o no: la tarea `review-pr` con `decide: agent` (la misma skill que la review de un PR ajeno, en modo propio: sin hilos y sin los menores) y, si encontró algo, `fix-findings` con sus hallazgos (`from: 'agent'`) en la rama del PR. Esa tarea corrige los críticos e importantes (amend y force-push, con su auto-review), deja los menores y lo que ya existía, toma ella misma las decisiones que no son un bloqueo real (las anota en _Decisiones propias_), y escribe solo los bloqueos reales (su definición está en la skill `fix-findings`, `plugin/skills/`) como preguntas en `## Preguntas` de la descripción, antes de _Fuera de alcance_, cada una con sus respuestas sugeridas en un comentario HTML oculto, `<!-- ronin:opciones ["…"] -->` (`prQuestions`, `platform/github/pr-body.ts`). El commit en que termina queda como revisado (`internalReviewedSha` en el estado local, con el commit fijado), así que su propio push no dispara otra vuelta, y el próximo commit (una respuesta, un ajuste pedido) se revisa solo en lo que cambió. Las preguntas se contestan mencionando a ronin en el PR, o desde la ficha del tablero, que las trae en el detalle (`questions`) y las manda como la decisión `answer` (`apps/api/dashboard/items/decision.ts`): al poner al día la descripción (la regla está en las skills, y la guarda la acción `pr.update-body`), saca las que quedaron resueltas. Los PRs de slice que ya estaban abiertos cuando llegó quedaron como revisados en su commit de entonces (`seedInternalReviews`, una sola vez, como `autoMergeDefaulted`): la review interna empieza con el trabajo nuevo, sin volver sobre PRs que alguien ya podía estar revisando. Mientras corre, el PR muestra el status `ronin/review`, el mismo de todo lo que ronin hace en un PR (#836); si falla (por ejemplo, Claude sin cuota), el status queda en verde con «no corrió», no se reintenta sobre ese mismo commit y el auto-merge no la espera; el tablero lo dice en la cabecera y en Aprobar, y _Acciones → Pedir la review interna_ la vuelve a correr (#491).
- **La autorrevisión (#442).** Las corridas que cambian código para atender una review se revisan antes de subir con un subagente (la skill `fix-findings`, con el modelo de `reviewWorkerModel`). En un PR de ronin sin cambios pedidos, la review interna va a revisar ese push, sobre lo que cambió, así que `fix-findings` con los hallazgos de una persona no la hace: el prompt lo dice (`selfReviewLine`, `selfReviewsOwnPr`).
  - **Donde sigue:** cualquier PR con `CHANGES_REQUESTED` (la review interna espera la aprobación), `fix-findings` de la review interna (su propio commit queda como revisado) y los PRs de otras personas.
  - **Cómo es:** el subagente recibe lo que la corrida ya leyó (las menciones, los hilos o los hallazgos, y los comentarios anteriores), se queda en el diff y en el código que lo llama o al que llama, y no corre tests ni lee specs que el cambio no toca. Un cambio solo de documentación o de textos lo revisa la corrida misma, sin subagente.
  - **Por qué:** medido entre el 23 y el 24/10, se llevaba de 1 a 5 minutos de las corridas largas, y en `review-request` corría además de la review interna.

### 14. Reacción por evento; el tick como conciliación

Antes, cada evento de GitHub que importaba despertaba un tick completo (todos los repos, todos los flujos), y el tick es _single-flight_: un evento que llegaba durante un tick esperaba a que ese terminara y después a otro entero. Medido en 419 corridas (13–15 de octubre de 2026): p50 0.9 min, p90 4.9 min, máximo 31 min, y más de la mitad de los disparos llegaban con un tick en curso. Una aprobación o un `/preview` podían esperar media hora detrás de una review larga.

Ahora cada evento tiene su handler:

- **Dispatcher** (`apps/api/webhooks/events.ts`, `scopeForEvent`): traduce el evento a un _scope_: los flujos que ese evento puede mover y los recursos que toca. Por ejemplo, un comentario en un PR mueve `issues`, `review` y `exploration` sobre `pr-N` (uno en un issue no mueve nada); el CI que termina mueve `auto-merge` e `issues` sobre cada PR de la suite; un PR en una rama `ronin/<issue>/…` suma `issue-<issue>`. Un evento que nada mueve se ignora.
- **Sin comandos por comentario** (#831): los flujos `pr-commands` e `idle-commands` y el 👀 al recibir una mención se borraron. Lo que pide el tablero despierta su flujo directo (`wake`), y dos procesos no toman el mismo pedido (`claimCommand`).
- **Lo propio no cuenta**: los comentarios y reviews de la cuenta de ronin no lanzan nada; sus PRs sí (uno recién abierto es parte del stack de un issue). Tampoco los comentarios de otra app que no mencionan a ronin (#370), como los del bot de Linear al vincular un issue, que eran una corrida de cuatro flujos sin nada que hacer: ronin lee ese vínculo después, en la corrida del issue. La review de un bot sí cuenta, porque puede importar al auto-merge.
- **Servidor** (`apps/api/webhooks/github.ts`, en el servidor de ronin, §15.2): recibe los eventos en `POST /api/webhooks/github`. Junta los eventos sobre lo mismo y lanza un handler (`webhooks/debounce.ts`). La espera depende del evento (#370): `check_suite` y `workflow_run`, que llegan en ráfaga, uno por workflow y casi siempre con 5 a 15 s entre uno y otro, esperan `WEBHOOK_BURST_DEBOUNCE_MS` (15 s). Todo lo demás, que es una persona esperando a ronin (un comentario, una aprobación, un label), espera `WEBHOOK_DEBOUNCE_MS` (1 s). Un evento de espera corta adelanta la ventana que ya estaba abierta para ese PR, así que nadie espera detrás de un check que llegó antes. Si para esos issues o PRs ya hay uno esperando en la cola, el nuevo le suma sus flujos en vez de encolar otra corrida (`enqueueEvent`: la clave es el repo y sus recursos, sin los flujos). Distintos PRs o issues tienen handlers propios, a la vez.
- **Handler** (`apps/api/webhooks/handler.ts`): un proceso por evento, como los workers. Corre los mismos flujos que el tick (`runScoped` en `tick.ts`), pero solo los del scope y solo los jobs que tocan sus recursos, con un discovery acotado (`findPrsNeedingReview([N])`, `findIssueCommands([N])`). A un comentario en un PR, que llega sin rama, le busca el issue del PR. Si ya hay otro handler esperando para el mismo scope, no hace falta otro: el que espera va a leer todo cuando le toque.
  - **Reiniciar el servidor no lo corta:** el servicio tiene `KillMode=process`, así que un deploy detiene solo el servidor, y cada handler termina su evento y sale solo.
  - **Tope:** tiene 120 minutos, fijos en el código, para todo el evento: esperar su turno y un cupo, y cada agente que lance. Pasado ese tiempo se corta junto con su grupo de procesos, que incluye el `claude -p` que esté corriendo. Los workers que lanzó tienen su propio grupo y siguen. Sus locks llevan su pid, así que el siguiente proceso los toma, y el tablero muestra la corrida como cortada.
- **Tick** (el planificador del servidor): sigue corriendo todos los flujos sobre todo, como conciliación. Levanta lo que ningún handler hizo (un webhook que no llegó, un runner apagado) y el trabajo periódico (exploración nocturna, poda de estado).

**Un solo emoji, "procesado" aparte** (`platform/state/processed-comments.ts`): el 👀 de ronin solo dice "recibido" — lo pone el servidor al llegar el comentario, o el flujo que lo procesa si el webhook nunca llegó. Que un comentario ya está atendido se guarda en el estado local (`processedComments`, por repo), y solo cuando el trabajo salió bien: una falla no se anota y se reintenta, como antes. Un comentario de antes de este cambio cuenta como atendido si el 👀 de ronin es anterior a `ACK_EYES_SINCE` (el deploy en el runner, 2026-10-16T01:03:19Z), que es cuando el 👀 todavía significaba "procesado"; el 👀 de acuse, posterior, no cuenta, y lo que se encontró así queda anotado como atendido, para no volver a preguntarlo en cada tick. Es una fecha fija a propósito: tomarla de la primera lectura del estado dejaba afuera el acuse que el servidor pone segundos antes de esa lectura, y ese comentario se daba por atendido sin responderse. Uno de más de 180 días cuenta como atendido siempre, y por eso las entradas de más de 180 días se podan. Es estado de este runner: con un solo runner por repo (hoy `ronin-agent`) no hace falta compartirlo; varios runners sobre el mismo repo necesitarían volver a guardarlo en GitHub.

**Dónde se buscan las menciones (#370).** En una corrida del tick (`withGithubMemo`), `findUnprocessedMentions` no lee los comentarios de cada PR por su cuenta, con 3 llamadas por PR. Se queda con lo de ese PR entre los comentarios de todo el repo actualizados en los últimos 3 días (`RECENT_COMMENTS_MS`): los de la conversación de issues y PRs (`issues/comments?since=`) y los de review (`pulls/comments?since=`), unas pocas páginas por corrida (`listRecentPrComments`). Los reviews, que REST no lista por repo, salen de una consulta GraphQL con los de todos los PRs abiertos (`readOpenPrReviews`); solo un PR que no estaba abierto al leerla pide los suyos (`/reviews`). Las menciones en un issue (`findUnprocessedIssueMentions`, de los comandos `/spike`, `/explore` y `/spec`) salen de esos mismos comentarios, sin llamada propia. En la corrida de un evento sobre un comentario, ni eso: el webhook trae el comentario (o el texto de la review) y la corrida busca las menciones de ese PR o issue solo en él, sin ninguna llamada (`scope.comments`, `commentOf` en `webhooks/events.ts`). Lo que dice un comentario no cambia, y una edición es otro evento. Si el debounce o la cola juntan varios eventos, sus comentarios se suman. Una mención más vieja todavía por atender en ese PR la ve el tick siguiente. Una mención en línea por atender toma su hilo entero del PR, porque el que vino en la ventana, o en el evento, puede no traer el comienzo. Una mención que falla se reintenta mientras esté en la ventana: tres días, mucho más que un tick. Fuera de una corrida (el tablero), cada PR se lee como antes.

**Quién trabaja en qué** (`platform/locks/locks.ts`): cada job declara el recurso que toma (`issue-N` para todo el stack de un issue y sus worktrees `ronin/N/*`, `pr-N` para un PR ajeno o de exploración, `update-<tag>` para la entrada de un release en Novedades), y los pasos de todo el repo (`assign`, `sweeps`, `auto-merge`) tienen su propio lock. Cada lock es una fila de la tabla `locks` (`platform/locks/locks-db.ts`) con un lease que su proceso renueva, así que uno que dejó un proceso muerto se toma.

- El **tick** saltea lo que está tomado: quien lo tiene ya lo está atendiendo.
- El **handler** toma todos los recursos de su scope antes de leer nada de GitHub, esperando a quien los tenga, en orden (no hay deadlock entre handlers). Lo que lee después es el estado posterior a lo que hizo el otro, nunca el de antes. Un job suyo con un recurso que no estaba en el scope (el issue que acaba de crear una asignación) lo toma sin esperar.
- `sweepOrphanedWorktrees` solo borra el worktree de un issue que nadie tiene tomado: un handler puede estar implementando una slice que todavía no tiene PR. El `plan` de un spec toma su issue mientras corre por lo mismo.

**Los locks** (#235, etapa 3.2; `platform/locks/locks-db.ts`): los locks de recursos y los cupos son filas de la tabla `locks`: cada una la tiene un proceso (`host:pid`) con un lease que renueva cada 30 s. Una cuyo lease venció se toma; una de un proceso de esta máquina que ya no existe, en el momento, como con los archivos. Lo que espera un cupo es una fila de `lock_waits`, y el tablero lee de ahí los cupos ocupados y la cola. Las reglas son las mismas.

**Cupo por repo**: la `concurrency` del repo (o las tareas por repo de Ajustes → General) y los topes por tipo (2 reviews externas, exploración de a uno) valen para el runner entero, no por proceso, pero cada repo tiene los suyos: cada job toma un slot de su repo (las filas `all-<i>` y la de su tipo en `locks`) antes de correr, y espera si no hay. Así, con 15 issues asignados en un repo y 5 en otro, los dos avanzan a la vez; antes el cupo era uno solo y el repo con más trabajo lo ocupaba entero. Cada repo suele usar su propia cuenta de Claude (`claudeConfigDir`), que es la cuota que este cupo protege. El tablero muestra los lugares ocupados de cada repo. Los jobs que nunca corren un agente (comandos, lanzar un worker) no toman slot: un `/help` no espera detrás de tres `claude -p`.

**Turnos (#474)**: con la base de datos, un slot libre del repo es del primero en la fila, no del proceso que pregunta primero. Cada job que espera tiene su turno en `lock_waits` (desde cuándo y su prioridad), y solo toma un slot si los que tiene delante son menos que los slots libres (`aheadOf` y `freeSlots` en `platform/locks/locks-db.ts`). Va primero el de mayor prioridad y, entre iguales, el que llegó antes. El que lleva más de 20 horas esperando pasa delante de todos.

**Prioridades (#508, `platform/workers/priority.ts`)**: una sola tabla de tipo de job → prioridad, que vale para los turnos de los slots (es la prioridad por defecto de `withSlots`) y para el orden del pool del tick (`byPriority` antes de `runJobs`, estable: entre iguales sigue el orden de antes, con el ciclo de Linear primero). Importa sobre todo cuando vuelve la cuota y todo lo que esperaba quiere arrancar a la vez:

| Nivel                 | Prioridad | Qué                                                                                                                                                                                                                            |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Una persona espera    | 40        | `fix-findings` en el PR de una persona, los pedidos del portal, las presentaciones; el pipeline de un issue cuando uno de sus PRs tiene cambios pedidos o está en verde (ahí corre su review interna y ahí decide una persona) |
| Review de un PR ajeno | 30        | `review-pr` con `decide: person`: su autor espera, así que va antes del trabajo nuevo de ronin; detrás de las respuestas directas, porque es la corrida más pesada y no destraba nada de ronin                                 |
| Trabajo nuevo         | 20        | el pipeline de un issue que arranca una slice o arregla checks, el plan, `/spike`, `/spec`, la lectura de una reunión; un tipo que no está en la tabla                                                                         |
| Fondo                 | 10        | Novedades, el PR de exploración y su lanzamiento                                                                                                                                                                               |

El auto-merge corre antes que el pool, como siempre. Los pedidos del tablero en el PR de un issue (`fix-findings`) no se pueden saber antes de correr: van con la prioridad de su issue. La exploración nocturna y sus funciones no toman slots: corren de a una por repo, en su worker. Que vuelva la cuota no arranca más de lo de siempre: la `concurrency` del repo y los topes por tipo siguen diciendo cuántos a la vez, y los workers del portal y de las reuniones que se relanzan juntos esperan su turno como cualquier job. El tope de cada tipo se sigue repartiendo por orden de llegada. Sin base de datos, el primero que pregunta se lo lleva, como antes.

**Estado local entre procesos**: el de cada repo, en `repo_state`, se lee y escribe con un lock de la tabla `locks` además de la cola en memoria.

**La cola de trabajos** (#235, etapa 3; `jobs/`). El tick y cada handler son trabajos en la tabla `jobs`, en vez de lanzarlos el cron y el servidor:

- **El planificador** (`apps/api/jobs/scheduler.ts`), dentro del servidor, pone en cola el tick a sus horas: con el intervalo del tick (30 minutos, editable en Ajustes → General) contados desde la hora en punto, así que :00 y :30. Uno ya en cola no se vuelve a encolar: un tick que sigue corriendo cuando llega la hora tiene exactamente uno detrás, como hacía `.tick.pending`. Cada 6 horas borra los logs y las corridas de más de 14 días y los trabajos terminados, lo que hacía el script del cron.
- **El despacho del outbox** (#501, `domains/model/outbox/`): en cada vuelta (cada 20 segundos), si hay una escritura que toca, el planificador encola un trabajo `outbox`, de a uno por vez, que manda las escrituras a sus integraciones. Sin escrituras anotadas, no encola nada. Ver [`INTEGRATIONS.md`](INTEGRATIONS.md) §7.
- **El seguimiento de los pedidos** (#838, `domains/portal/progress.ts`): en cada vuelta, si el modelo movió un work o un cambio desde la última que vio el proceso (`work.state`, `change.created`, `change.state`), y una vez al arrancar, el planificador encola un trabajo `portal-progress`, de a uno por vez, que lleva cada pedido abierto a lo que dice su work (16.5). No lee GitHub ni el tracker para saber en qué está.
- **El webhook** encola su handler (tipo `event`) después de juntar la ráfaga; uno idéntico ya en cola no se duplica.
- **El runner local** (`apps/api/jobs/runner.ts`) toma los trabajos cada 2 s, con `FOR UPDATE SKIP LOCKED` y un tope por tipo (un tick, 20 handlers, un despacho del outbox, un seguimiento de los pedidos), y arranca cada uno en su proceso, como `launchWorker`, con `RONIN_JOB_ID`.
- **El proceso del trabajo** (`apps/api/jobs/child.ts`, `runAsJob`) renueva su lease cada 30 s y marca cómo terminó (`done`, `failed`, o cortado por una señal). Por eso un reinicio del servidor no lo corta ni lo duplica. Uno que deja de renovar el lease (su proceso murió) queda `lost`: no se reintenta, el próximo tick concilia.
- **El cron sobra:** `pnpm cron:remove`. El script que instala sale sin hacer nada si encuentra `DATABASE_URL`, por si quedó.

**Métricas**: el handler loguea `event_start` con `delayMs` (desde que llegó el evento hasta que tiene sus recursos) y `event_complete` al terminar, junto al `tick_complete` del tick.

### 15. Tablero web (#65, #85, #93, #111, #155, #158, #195)

Una página para ver qué está haciendo ronin sin recorrer GitHub issue por issue ni leer el log: qué agentes corren y qué hacen paso a paso, qué issues esperan a alguien y por qué, cómo va cada stack de slices, qué previews están arriba y cuánto le queda a cada cuenta de Claude. Cada issue o PR tiene su ficha, con lo que dice en GitHub, y desde ahí se le pueden pedir a ronin los comandos más usados (15.11). Cada app que ronin explora tiene su página, con las fichas de su PR de exploración para revisarlas una por una, sus corridas y su inventario, y desde ahí se la explora a pedido (15.12). Cualquier PR se revisa archivo por archivo, con su revisión (15.14); uno de ronin se decide desde su encabezado: aprobar y mergear, pedir un ajuste o cerrar (15.15). Los admins publican los despliegues de cada repo (§18). Lo que se hace desde la página sale en GitHub a nombre de quien entró, con la cuenta de GitHub que conectó (15.3). Se ve solo por la tailnet.

#### 15.1 Qué muestra

- **Barra lateral: solo issues (#100).** Arriba, _Hoy_, _Corriendo ahora_, _En cola_ y las páginas propias, entre ellas _Exploraciones_ (15.12), con cuántas fichas esperan una decisión, y _Despliegues_ (§18), solo para admins, que dice _en curso_ mientras corre el workflow de un release. Después, _Exploraciones_, con cada app de `explore` y su estado (explorando, fichas por decidir, esperando a ronin o sin PR), que se busca por el nombre de la app o el número de su PR; y cada repo de ronin con:
  - **Sin buscar,** el trabajo pendiente: los trabajos de ronin del modelo (#501, B5; `items/works.ts`), aunque no haya corrido un agente, y los issues sobre los que ronin trabajó en los últimos 3 días (un pedido, una review del PR de una persona) mientras sigan abiertos. Uno cerrado (completado o no planeado, según `listRecentlyClosed`) sale de la lista salvo que sea el que está abierto en la ficha; se encuentra buscándolo por su número.
  - **Buscando** (título, número, `ENG-n` o el número de un PR), o filtrando por un ciclo o un proyecto de Linear (15.13), todos los issues abiertos del repo (`listOpenIssues`, en la misma lectura cacheada).

  **Un trabajo se nombra por su clave** en el tablero: en GitHub Issues es `owner/repo#552`, así que su URL y sus corridas siguen como antes; en otro tracker lleva el workspace delante (`<workspace>/ENG-12`), porque dos workspaces pueden tener cada uno un ENG-12.

  **Los PRs viven en su issue** (`linkPrs` en `items/github.ts`): una slice de ronin en el suyo, por la tarea del modelo y su cambio; si no, el issue abierto que cierra (`closingIssuesReferences`, por GraphQL); si no, el issue abierto cuyo número lleva la rama (`feat/405-…`, `valeria/228/slice-12`). Las corridas sobre esos PRs cuentan como del issue. Buscar el número de un PR muestra su issue con la slice resaltada.

  **Lo que no tiene issue:** un PR sin issue ni número en la rama, o la entrada de un release en Novedades, solo aparece mientras corre (_Corriendo ahora_) y en _Hoy_. Un número que no está en la lista ofrece _Abrir #N_: el servidor le pregunta a GitHub si es issue o PR (`itemKindOf`) y abre la ficha aunque esté cerrado.

  **El punto y el ícono (#129).** El punto de color dice lo que hace ronin: corriendo, esperando, bloqueado o un error. Un issue bloqueado queda en su lugar de la lista, con el punto rojo: no tiene grupo propio. El ícono junto al número dice cómo está el ítem en GitHub, con los íconos y colores de GitHub (Octicons, en `web/vendor/octicons.js`, MIT):
  - **Issues:** abierto (verde), cerrado como completado (check morado) y cerrado como no planeado (círculo gris tachado).
  - **PRs:** abierto (verde), draft (gris), mergeado (morado) y cerrado sin mergear (rojo).
  - **Dónde aparece:** en la barra lateral, en las slices (la pendiente, que todavía no tiene PR, sigue con su punto) y en _Necesitan tu atención_. En la ficha va además como la pastilla de GitHub ("Abierto", "Cerrado", "Mergeado"…).
  - **De dónde sale:** los abiertos, de la lectura cacheada del repo. Los cerrados, de una sola consulta GraphQL por lectura (`listRecentlyClosed`: los últimos 100 issues y PRs cerrados, con `stateReason`, que el `gh` 2.45 no trae). Uno más viejo, abierto con _Abrir #N_, toma el estado de su ficha.
  - **Accesibilidad:** cada ícono lleva el estado en palabras (`aria-label` y `title`).

  Cada fila lleva un punto de estado, el número, la preview si el issue tiene una (_preview_ en verde cuando está lista, _preview…_ mientras prepara los datos o se actualiza), cuántas slices van mergeadas (o el PR de una persona: "PR #910 de dev-ejemplo"), el `ENG-n` y el proyecto si hay Linear, la última línea del agente (o lo que espera: "esperando review en #881", "conflictos en #904", "aprobado, falta el merge de #401") y hace cuánto. Un issue elegido, corriendo o bloqueado se despliega en sus slices.

  **El orden es fijo:** dentro de cada grupo, el número más nuevo primero. Que un agente arranque sobre un issue no lo mueve; lo dice su punto.

- **Centro: la ficha del ítem.** Pestañas, una por ítem abierto; al cargar se abren las de los agentes que corren. Cada una muestra la ficha del issue o PR, tenga corridas o no:
  - **Encabezado.** Título, repo y el botón _Acciones_ (15.11). Los links a GitHub y a Linear están en el contexto, a la derecha. En un PR de ronin, también _Cerrar_, _Ajustar_ y _Aprobar_ (15.15); en el de una persona, _Revisar_ (15.14). Debajo, chips con su estado. El PR del ítem (o, en un issue, el de la slice que avanza) suma si tiene conflictos con su base, sus checks, la review y si es draft. Un issue suma cuántas slices van mergeadas y qué espera.
  - **Corridas, al final de la fila del estado** (#518; antes a la derecha de las pestañas, donde una corrida en curso cortaba los atajos y la hora de lectura). Mientras corre una, un chip con su nombre y su reloj que abre su transcript; si la última falló, un chip rojo con su error; un pedido al tablero que todavía no tiene su corrida, en cola o arrancando. Y _Historial (N)_: todas las corridas de los últimos 14 días, por día y con lo que suman (#363), y lo pedido a ronin desde el tablero junto a su corrida, con lo que respondió, o en una fila propia si no tiene una (auto-merge). Reemplaza a la línea de _Actividad_ y a las filas de los pedidos bajo ella, que empujaban las pestañas hacia abajo. Lo que no tiene pestañas (la entrada de una versión en Novedades) conserva su línea de actividad.
  - **Pestañas _Fichas_, _Corridas_ e _Inventario_,** solo en un PR de exploración, que es la página de su app (15.12). _Fichas_ va primera: las propuestas que trae, para revisarlas y decidir. Mientras está abierta, la columna de contexto se oculta para dejarle lugar.
  - **Pestaña _Archivos_,** en un PR y en un issue con un PR que avanza: el diff con sus hilos, para comentar y revisar (15.14). Como _Fichas_, ocupa también la columna de contexto.
  - **Pestaña _Preview_** (#518), la última, mientras el PR del ítem tiene una preview arriba o la tuvo en el último día (un pedido o una corrida de preview de las últimas 24 h). Va última para que los atajos de las demás no cambien. Su estado en un chip (lista, preparando los datos, actualizándose, levantándose, pausada, reanudándose, no se pudo, abajo; una pausada dice cuándo y por qué, y ofrece _Reanudar la preview…_), la URL con _Abrir_ y copiar, cuánto le queda, _Levantar de cero…_ y _Bajarla_ (las acciones `preview` y `preview-stop`), los usuarios de prueba con la contraseña oculta hasta mostrarla, los datos preparados y la historia de la preview: sus pedidos y sus corridas, cada uno con su transcript. Si falló, lo último que respondió ronin (el error y la cola del log). Los usuarios y los datos los guarda el estado de la preview (`pr_previews`: `users`, y en `data` lo que dejó la última preparación, con lo de una actualización sumado) y llegan en el detalle del ítem (`preview`), no en el snapshot que reciben todos.
  - **Pestañas _Issue_ y _PR_.** La descripción del issue y la de su PR (o la del PR y la de su issue de tracking), cada una con su conversación debajo: los comentarios del issue en _Issue_; los comentarios, las reviews y los hilos del PR en _PR_, con los de ronin marcados. Un issue con un PR abierto abre en la pestaña del PR, que dice qué se hizo (y, en _Qué se pidió_, qué se pidió). Es el markdown de GitHub, saneado (15.3). La de un PR de ronin se muestra por secciones, con _Decisiones propias_ destacada (15.15). Un `#123` abre ese ítem en el tablero si está en la barra lateral, y si no, en GitHub.
  - **El transcript de una corrida** se abre desde el chip de las pestañas, el historial o la pestaña _Preview_, con "← Ficha" para volver: los textos del agente y sus pasos (leyó, buscó, editó, corrió), arriba las corridas del ítem y abajo el estado, el reloj, el modelo y el worktree. Los agentes de una misma preview (catálogo de seeds, _Revisión de los seeds_, datos de preview, datos al actualizarse) son **una corrida, _Preview_**: cada uno se guarda con el mismo `group` (`platform/agents/run-group.ts`: `preview:<pr>:<cuándo>`, puesto con `withRunGroup` alrededor de la preparación de datos en `domains/previews/preview/start.ts` y `update.ts`), y el tablero los junta. En la actividad y en la lista de corridas va una sola, con su duración y su costo sumados, que está corriendo mientras corra un paso y, si no, termina como su último paso (o como el primero que falló); en el transcript, una fila _Pasos_ abre cada uno. _Hoy_, la barra lateral y el contexto dicen "Preview: Revisión de los seeds". Las corridas anteriores a esto no tienen grupo y siguen sueltas. Una corrida en curso se sigue en vivo, y si arranca una nueva sobre el ítem abierto, aparece sola. Lo que no es un issue ni un PR (la entrada de un release en Novedades) abre directo en el transcript, igual que una corrida elegida en _Hoy_.
- **Contexto, a la derecha.**
  - El link al issue o PR en GitHub y, si tiene, al issue de Linear con su estado, proyecto y ciclo. Si el issue de Linear no está entre los que lee el tablero, solo su `ENG-n` con el link, del comentario de su bot.
  - El motivo de un bloqueo y cómo destrabarlo.
  - El árbol de slices con sus PRs, checks y reviews.
  - Los checks del PR que está avanzando.
  - La preview, con su URL y cuánto le queda, y _Ver usuarios y datos_, que abre su pestaña. Mientras ronin prepara los datos que piden los pasos de prueba, lo dice, y la URL ya se abre con los seeds base (#898, parte 5).
  - Los datos de la corrida: tarea, modelo, cuenta, duración, costo y worktree.
- **Barra de estado.** El uso de cada cuenta de Claude en la ventana de 5 horas y en la semanal, los cupos de agentes ocupados, la cola, las previews, el último tick y si GitHub no responde.
- **_Hoy_, la vista de inicio.**
  - **Los números del día:** corridas, cuántas terminaron bien, duración mediana y p90, costo y errores, con los de ayer al lado y una mini línea de los últimos 7 días.
  - **_Necesitan tu atención_:** los issues bloqueados con su motivo, los PRs de ronin que esperan review o merge (el que más espera primero, desde la última corrida), el PR de exploración y las previews arriba. Cada fila abre su ítem; la del PR de exploración, la página de su app.
  - **Con Linear (§15.13), el ciclo actual:** una barra por estado y un gráfico de issues en el ciclo contra hechos, día por día. Debajo, el desglose por proyecto (un clic filtra la barra lateral) y quién tiene lo que falta.
  - **Las últimas 12 horas:** un carril por repo y cada corrida como una barra. Al hacerle clic, se abre esa corrida.
- **Teclado (#195).** En la ficha, mientras no se escribe: `1`–`9` van a una pestaña; `j`/`k` a la siguiente o anterior unidad de la pestaña (sección de la descripción, comentario, archivo en _Archivos_, ficha en _Fichas_); `d`/`u` media página; `gg`/`G` al inicio o al final; `]p`/`[p` al siguiente o anterior PR de ronin que espera una decisión (listado, no draft, sin aprobar y sin un agente corriendo). `?` abre la ayuda con todos, también desde el botón junto a las pistas de la barra de pestañas. `Ctrl/Cmd + número` no se usa: el navegador lo reserva.
- **Celular.** La barra lateral es la lista principal, y un ítem abre su ficha con el contexto debajo.
- **Movimiento.** Poco y rápido (120–200 ms): lo que se señala cambia de color suave, y lo que aparece (una página, el cuerpo de una pestaña, un menú, un panel, un diálogo, un aviso, las slices de la barra lateral) entra con un fundido o un desplazamiento corto en vez de aparecer de golpe. Nada se anima al irse. En el celular, los paneles que suben desde abajo entran desde abajo. La página y el cuerpo de una pestaña solo cambian de opacidad, para que un hijo fijo (el árbol de archivos en el celular) no se mueva mientras entran. Con _reducir movimiento_ en el sistema no hay animaciones ni transiciones, y el punto de una corrida en curso queda quieto, como antes.
  - **Lo que cambia solo se nota** (#372). Cuando un ítem de la barra lateral pasa a corriendo, bloqueado o esperando, su fila se ilumina un segundo y se apaga. Un paso nuevo del transcript de una corrida en curso entra con el mismo fundido que el resto.
  - **Al saltar a algo** (`j`/`k`, un comentario o un archivo en _Archivos_, una línea citada de las notas de una reunión), el destino queda remarcado un momento.
  - **Cargas sin saltos.** La ficha, el transcript de una corrida, la lista de pedidos y el historial de corridas muestran un esqueleto con su forma mientras llegan, en vez de «Cargando…».
  - **Los botones que mandan algo** quedan desactivados y dicen qué hacen («Enviando…», «Aprobando…», «Cerrando…») mientras esperan al servidor; no se puede mandar dos veces. El aviso de abajo (toast) trae un check cuando salió bien, y es lo único que se va con un fundido; todo lo demás se cierra al instante.
  - **Lo que gira:** la flecha de lo plegable (los pasos del historial, los archivos, las citas de una reunión) gira en vez de cambiar de carácter.
  - **Un loader por cosa en curso** (#519). El punto que gira (`.dot.live`) va en un solo lugar por pantalla para cada cosa en curso, el que la cuenta; los demás lugares que la nombran usan el punto azul fijo (`.dot.run`, `RunDot` con `still`). En la ficha gira el chip de la corrida a la derecha de las pestañas, o la tarjeta de la pestaña _Preview_; la pestaña de arriba y la fila de la barra lateral del ítem abierto quedan fijas, y las de los otros ítems siguen girando. En el transcript gira el paso y no su grupo; en el historial, la corrida y no el pedido que va debajo ni sus pasos. Las tarjetas «Ahora» de un pedido o una reunión giran, y la tarjeta de la corrida y el chip de la cabecera no. Los checks pendientes de GitHub no giran: no son trabajo de ronin. En las listas de cosas distintas (despliegues, agentes de una exploración, fichas, previews en _Hoy_, reuniones) los puntos van fijos.
  - **Para lectores de pantalla:** un ítem que pasa a bloqueado se anuncia en una región `aria-live`, y el toast es un `status` (o un `alert`, si algo no se pudo).
  - **Con _reducir movimiento_,** los resaltados se ven el mismo tiempo pero sin desvanecerse, y los esqueletos quedan quietos.
- **Las palabras de cada integración** (#611). Un cambio de código y un issue se nombran como los nombra su integración: «pull request» en GitHub, «merge request» en GitLab, «incidencia» en Jira. El registro las tiene por integración (`platform/integrations/registry/vocabulary.ts`: singular, plural, artículo y cómo se escribe el número), el snapshot manda las de cada repo según las integraciones de código y de issues de su workspace (`vocabulary`, `platform/integrations/registry/repo-vocabulary.ts`; sin base, las de GitHub) y la página las pide con `useWords()(repo)` (`lib/words.ts`: «el pull request #12», «al merge request !12»). El tablero no escribe «pull request» a mano: `test/tone` lo encuentra. Donde no hay un repo (una lista de varios workspaces), «cambio».
- **Actualización.** La página pide el snapshot cada 5 segundos mientras está visible, y el transcript de una corrida en curso le llega por _server-sent events_. La ficha se vuelve a pedir cada 30 segundos (el servidor la tiene en caché, 15.8). El centro solo se redibuja si algo cambió, así que leer, seleccionar texto o tener el menú abierto no se interrumpe. No hace falta recargar.

#### 15.2 El servidor de ronin: API y aplicación web

El servidor que recibía los webhooks pasó a ser el servidor web de ronin (`src/server/`, servicio `ronin-server`), con una **API** en `/api/*` y la **aplicación web** del tablero en todo lo demás. Los webhooks son parte de la API.

```
src/server/
  index.ts             el proceso: los dos listeners
  public.ts            lo que atiende el listener público: los webhooks y el portal de pedidos (§16)
  portal.ts            el portal: su página y su API
  tailnet.ts           lo que atiende el de la tailnet: la app y toda la API
  api/
    webhooks/          POST /api/webhooks/github: github.ts, events.ts, handler.ts (§14)
    apps/api/http/auth.ts            /api/auth/login, /callback, /logout y /me
    dashboard*.ts      los datos del tablero
    portal*.ts         la API del portal y su administración (§16)
src/apps/dashboard/     el tablero, en React: Vite lo arma en dist/public/dashboard/assets/
  public/              index.html, el CSS, theme.js y las fuentes, tal cual
  vendor/              marked, DOMPurify y los íconos de GitHub, copiados como vienen
  src/shell/           el marco: la barra lateral, la columna de contexto, la barra de estado, las rutas y lo que lee para ellas;
                       hooks.ts, lo que las páginas leen del marco (hooks) y le piden (useShell)
  src/pages/           una por archivo, o una carpeta cuando tiene varios (deploys/: la página, el diálogo, lo que comparten)
  src/lib/             lo que no dibuja (las fechas, el markdown de GitHub, las pestañas de un ítem)
src/apps/portal/        la página del portal de pedidos
```

- **Listener público** (`SERVER_PORT`, 3939; `WEBHOOK_PORT` se sigue leyendo si no está). Es al que llega la URL pública del portal (`PORTAL_URL`), por el túnel de Cloudflare y nginx-proxy-manager. Atiende `POST /api/webhooks/github`, más el alias `/webhook` de la ruta anterior, y, con el portal configurado, el portal de pedidos (§16): su página y `/api/portal/*`. Cualquier otra ruta responde 404: el tablero y su API nunca se sirven ahí. La restricción está en el código, así que no depende de cómo esté configurado el proxy.
- **Listener de la tailnet** (`127.0.0.1:SERVER_TAILNET_PORT`, 3940).
  - **Solo en `127.0.0.1`:** no se ve desde la LAN ni desde otra interfaz.
  - **Publicación:** `pnpm server:setup` (o, en Docker, el entrypoint) lo publica con `tailscale serve --bg --https=8443` (`DASHBOARD_TAILNET_HTTPS_PORT`) en el nodo principal, nunca con `funnel`.
  - **Quién lo ve:** el nodo del tablero no es el de las previews (§12): la política les abre a los externos solo el nodo de las previews, así que al tablero llega solo el equipo. En una instalación a mano sin nodo de previews, el 8443 queda fuera de `PREVIEW_PORT_RANGE`, lo único que la política les abre a externos en ese nodo.
  - **HTTPS y LAN:** `tailscale serve` pone el HTTPS que necesita la cookie de sesión. Desde la LAN se entra por la misma URL, con Tailscale en el equipo.
  - **Solo con login configurado:** arranca solo si están las variables del login (15.3); sin ellas, el servidor atiende únicamente los webhooks.
- **La aplicación** son archivos estáticos sin datos adentro: todo lo pide a la API. Se sirve sin sesión, y cuando la API responde 401 muestra el login con correo y contraseña (`shell/Login.tsx`), con el motivo si la sesión venció mientras se usaba; `/contrasena?token=…` es la página del enlace para crear o cambiar la contraseña. Si en ese momento hay algo escrito (un diálogo abierto, un comentario a medias), la página se queda: un aviso arriba abre el login en otra pestaña y el diálogo vuelve a dejar enviar. Una ruta que no es un archivo devuelve la app. Un issue o un PR se abre en el mismo camino que en GitHub (`/<owner>/<repo>/issues/<n>`, `/<owner>/<repo>/pull/<n>`), así que se pasa de uno a otro cambiando solo el dominio. Un trabajo de otro tracker va bajo su workspace con su clave: `/<workspace>/pulls/<clave>` cuando ya tiene PR y `/<workspace>/issues/<clave>` antes. Los enlaces viejos (`/i/<owner>%2F<repo>%23<n>`, `/i/<workspace>%2F<clave>`) siguen abriendo y la barra toma la ruta nueva. `pnpm build` arma el tablero con Vite en `dist/public/dashboard/`: `index.html`, con el JS que lo abre (`assets/dashboard-<hash>.js`), lo que hay en `src/apps/dashboard/public/` y, en `assets/`, cada página que se carga recién cuando se abre (#504, `shell/lazy.ts`): Despliegues, Exploraciones, Reuniones, Métricas, Pedidos, Ajustes y, en un ítem, Archivos y las fichas. Todo lo que el JS de apertura necesita va adentro de él, así que abrir el tablero no espera otro archivo. Una vez que el tablero muestra el primer snapshot, el navegador pide el resto en segundo plano, y abrir una de esas páginas no espera. Una página abierta antes de un despliegue que pide un archivo que ya no está se recarga una vez, con el build nuevo.
- **Errores aislados.** Un pedido que tira un error responde 500 y se loguea, sin tirar el proceso que recibe los webhooks. Si igual se cae, systemd lo reinicia y el tick levanta lo que llegó mientras tanto.
- **La ruta de los webhooks.** Pasó de `/webhook` a `/api/webhooks/github`. `scripts/init-webhooks.sh <url>` busca el hook de ronin por la URL nueva o por la vieja del mismo dominio y le cambia la URL, en vez de crear un segundo hook que entregaría todo dos veces. El alias `/webhook` se puede sacar cuando ningún hook apunte ahí.

#### 15.3 El login: las cuentas de ronin (#617)

La tailnet ya limita quién llega. El login suma una segunda barrera, y es de ronin, no de una integración: con integraciones por workspace (#501), atarlo a GitHub no tenía sentido (un workspace con GitLab, una persona en dos workspaces). Hasta #617 era el OAuth de GitHub con el scope `repo`.

- **Las cuentas** son las del portal (16.2, `domains/access/accounts.ts`): correo, contraseña con scrypt, invitación y recuperación por un enlace de un solo uso (24 horas, guardado por su hash), `sessionVersion` y desactivarla. Una cuenta con `login` entra al tablero como ese usuario del equipo (`domains/access/dashboard-accounts.ts`); sin `login`, solo al portal. Una persona con las dos entra a ambos con la misma contraseña.
- **El usuario** es la clave del equipo, de los admins y de todo lo que el tablero dice quién hizo. Para quien entraba con GitHub, es su login de GitHub: nada de eso cambia.
- **Nadie se registra.** Un admin le da la cuenta a una persona del equipo desde Ajustes → Usuarios (§19.3): la que tiene ese correo si existe (una del portal: desde ahí son la misma), o una nueva, y el enlace por correo. Si el correo no sale, el enlace se muestra al admin. El primero, con `pnpm accounts invite <usuario> <correo> --admin`, que lo imprime.
- **Las cuentas de antes** se unen por correo al arrancar (`linkByEmail`): una persona del equipo con correo y sin cuenta toma la cuenta del portal con ese correo y sin `login`. Las demás las da un admin.
- **Flujo.** `POST /api/auth/login` con `{ email, password }`; `/forgot`, `/link` y `/password` como en el portal. Un correo sin cuenta responde lo mismo, y tarda lo mismo, que una contraseña mal. Topes por correo y por IP para los intentos fallidos y los enlaces (`RateLimit`).
- **Quién entra.** Una cuenta con `login`, activa, con contraseña, de un administrador (`DASHBOARD_ADMINS` o del equipo) o de alguien del equipo de Ajustes (#834). Se vuelve a mirar en cada pedido, así que sacar a alguien lo deja afuera en el momento. Quitarlo de la lista le quita también el `login` a su cuenta, que sigue para el portal.
- **Sesión.** Es una cookie, `__Host-ronin_session` (formato `v4`), con el login, la cuenta y su `sessionVersion`, el vencimiento (la sesión de Ajustes → General, 7 días) y un id al azar, cifrada con AES-256-GCM con una clave derivada de `DASHBOARD_SESSION_SECRET`: GCM rechaza una cookie cambiada a mano. No lleva ningún token. Es `HttpOnly`, `Secure` y `SameSite=Lax`, y el prefijo `__Host-` hace que el navegador solo la acepte con `Secure`, `Path=/` y sin `Domain`: otro sitio en el mismo host no puede ponerle una encima. Cambiar el secreto cierra todas las sesiones, y una cookie de un formato anterior (`v3`, la del OAuth) pide volver a entrar.
- **La cuenta, en cada pedido** (`domains/access/account-cache.ts`, unos segundos de caché): activa, con el mismo `login` y la misma `sessionVersion`. Cambiar la contraseña, desactivar la cuenta o quitarle el `login` cierra todas sus sesiones.
- **En el servidor** (`apps/api/http/sessions.ts`). El id de la cookie nombra la sesión en `dashboard_sessions`, que guarda solo su hash, el login y hasta cuándo vale. Cada pedido comprueba que siga ahí y no haya vencido, con una caché en memoria de unos segundos. Una cookie cuya sesión ya no está no sirve, aunque descifre. Una persona puede tener sesiones en varios navegadores; salir cierra la de ese.
- **Actuar en GitHub como la persona** (15.11, 15.12) va con la cuenta que conectó en «Mis cuentas» (19.3, `domains/access/my-accounts.ts`), sellada en `person_accounts`. `tailnet.ts` la pone en `session.token` en cada pedido; sin ella, `session.token` es vacío y lo que la necesita responde 409 con `NOT_CONNECTED` (`platform/github/github-as-user.ts`), sin pedírselo a GitHub. Un 401 de GitHub con esa cuenta responde 409 con `ACCOUNT_REFUSED`: pide conectarla de nuevo y la sesión del tablero sigue. Con una sola persona (el preajuste personal), sin conectar nada, va con su propio token.
- **Las entradas,** las salidas y los intentos fallidos van también a `logs/auth-<día>.log`, que sobrevive a los despliegues.
- **Lo demás:**
  - Un pedido que no es `GET` y trae un `Origin` de otro sitio recibe 403. Las acciones además solo aceptan JSON, que un formulario de otro sitio no puede mandar.
  - La app se sirve con una CSP que solo permite scripts propios (`script-src 'self'`, `frame-ancestors 'none'`). Por eso las fuentes van en `src/apps/dashboard/public/fonts/` y no se cargan de Google Fonts.
  - Todo lo que viene de los agentes se escapa antes de insertarse en la página, y además ya pasó por `redact()` al escribirse.
  - El markdown de GitHub (la descripción de un PR de cualquiera, un comentario) no es confiable: lo interpreta `marked` y lo limpia `DOMPurify`, copiados en `src/apps/dashboard/public/vendor/` porque la CSP no deja cargar scripts de afuera. Se descartan estilos, formularios e iframes, y cualquier link que no sea `http(s)`, `mailto` o `#`. Las imágenes pasan a ser links, porque la CSP tampoco las cargaría.

**Qué repos ve cada sesión (#106, #834, `teamAccess` en `domains/access/team.ts`).** Solo los roles de ronin lo dicen: los permisos de GitHub no cuentan.

- **Administradores:** los de `DASHBOARD_ADMINS` y los que se hagan administradores en Ajustes (§19.3) ven todos los repos. Sin definir, no hay ninguno. El arranque dice en el log quiénes son.
- **El resto del equipo:** los repos de cada workspace donde su rol no es _Sin acceso_ (§19.3), con o sin su cuenta de GitHub conectada. Esa cuenta es solo para actuar en GitHub como la persona.
- **Quién entra:** una cuenta del equipo (15.3), aunque no vea ningún repo todavía.
- **Qué puede hacer en cada repo, y qué repos se le ocultan:** Ajustes → Usuarios (§19.3), aplicado en `teamAccess`.
- **Dónde se aplica:** en el servidor. `tailnet.ts` calcula el acceso en cada pedido y `handleDashboard` lo guarda para todo el pedido (`AsyncLocalStorage`). Todas las lecturas de `apps/api/http/dashboard.ts` pasan por `visibleRepos()` y `listRuns()`, que solo devuelven lo de esos repos, y fuera de un pedido no devuelven nada. El snapshot, _Hoy_, la cola y el uso de las cuentas de Claude salen filtrados. Pedir por nombre algo de otro repo (una ficha, un transcript, una captura, una acción, _Nuevo issue_) responde 404.
- **El workspace del tablero (#708, `domains/access/workspace-scope.ts`):** `handleDashboard` achica los repos que ve la sesión a los del workspace que eligió la página. La página lo guarda en la cookie `ronin_workspace`, porque un `EventSource` no manda encabezados. Sin la cookie, o con uno que no es de la persona, se usa el primero de los suyos, así que siempre se está en uno. Así cada página y cada flujo de eventos lo siguen sin filtrar por su cuenta. `/api/settings` no se achica, porque en Ajustes se configuran todos. Un repo que no es de ningún workspace queda en todos. El snapshot dice el workspace aplicado y los de la persona (`workspaces`), y la barra lateral los muestra en su menú. Qué repos tiene cada workspace se relee cada 10 s como mucho, y al cambiar algo en Ajustes, en el momento.

#### 15.4 De dónde sale cada dato

| Dato                                           | Fuente                                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Corridas, transcripts, _Hoy_                   | El registro por corrida, `logs/runs/` (15.5)                                             |
| Uso de cada cuenta de Claude                   | `logs/usage/<cuenta>.json`, y su historial en `logs/usage/history/<cuenta>.jsonl` (15.6) |
| Motivo de un bloqueo                           | `blocks` en el estado local del repo (15.7)                                              |
| Lo que espera un cupo                          | `lock_waits` (15.7)                                                                      |
| Cupos ocupados                                 | las filas `all-*` de `locks`                                                             |
| Issues, slices, PRs, checks                    | GitHub, dos llamadas por repo (15.8)                                                     |
| Descripción y comentarios de un issue o PR     | GitHub, al abrir su ficha (15.8)                                                         |
| Archivos de un PR y sus hilos de review        | GitHub, al abrir _Archivos_ (15.14)                                                      |
| Lo visto y la revisión pendiente de la persona | GitHub, con su token, al abrir _Archivos_ (15.14)                                        |
| Corridas de exploración                        | El registro de cada corrida (`logs/exploration/`, §11.8) y el de sus agentes (15.5)      |
| Fichas e inventario de una app                 | El clon del repo de producto, en la rama del PR de exploración o en la base (15.12)      |
| Previews                                       | `pr_previews`, las de su repo (las pausadas también)                                     |
| Último tick y último evento                    | `tick_complete` y `event_complete` en `logs/tick-*.log`                                  |

#### 15.5 Registro por corrida (`platform/agents/run-record.ts`)

Cada corrida de agente escribe `logs/runs/<día>/<runId>.jsonl`, con una línea JSON por evento:

- **`run_start`:** repo, tipo de tarea, issue o PR, slice, modelo, effort, cuenta, worktree, `pid` y hora de inicio. Lo escribe `runAgentTask`.
- **`text`, `tool` y `tool_error`,** a medida que pasan. Es lo mismo que va al log diario, con la misma truncación y sin el contenido de los `tool_result`. La corrida se los pasa al registro (`onStep` y `onStats` de la tarea del agente) además de loguearlos.
- **`run_end`:** el resultado (`ok`, `error`, `timeout` o `usage_limit`), la duración y los totales del evento `result` de `claude -p` (costo, tokens, turnos, `session_id`).

Cada campo pasa por `redact()` antes de escribirse. Una corrida sin `run_end` cuyo `pid` ya no vive se muestra como cortada. Si el registro no se puede escribir, la corrida sigue igual. `run-tick.sh` (generado por `scripts/setup-cron.sh`) borra las carpetas de más de 14 días, como los `tick-*.log`. El transcript completo que Claude Code guarda en `<claudeConfigDir>/projects/` no se usa, porque trae los `tool_result` enteros, sin redactar.

#### 15.6 Uso de cada cuenta (`platform/claude/claude-usage.ts`)

Cada corrida de `claude -p` emite en el stream un `rate_limit_event` con el uso de la cuenta en la ventana de 5 horas y en la semanal, y cuándo se reinicia cada una. La corrida guarda el último en `logs/usage/<cuenta>.json`, con la hora en que se midió. La cuenta se nombra por su `claudeConfigDir` (`.claude-northwind` → `northwind`). Cuando una corrida termina por límite de uso, o un `rate_limit_event` dice `rejected`, la cuenta queda marcada sin cuota (`limitHitAt`) hasta `limitResetAt`, o hasta la próxima medición que no diga `rejected`. Cada medición, y cada vez que se topa el límite (`limitHit`), se agrega además como una línea a `logs/usage/history/<cuenta>.jsonl`: es lo que permite ver cuánto se llenó cada ventana antes de reiniciarse, para el aprovechamiento de la suscripción en Métricas.

Una cuenta sin corridas recientes muestra un dato viejo, con su antigüedad a la vista. No se usa el endpoint que lee `/usage` de Claude Code (`/api/oauth/usage`): no está documentado, y con un token vencido habría que refrescarlo, compitiendo con Claude Code por el mismo `.credentials.json`.

**Cuándo una corrida se quedó sin cuota** (#508). Solo cuenta lo que dice Claude Code, nunca el texto del agente: una línea de stdout que no es stream-json, stderr, el `result` con `is_error`, el mensaje que Claude Code arma por un error de la API (`model: "<synthetic>"`) y un `rate_limit_event` con `status: "rejected"` (salvo que pueda seguir con uso extra, `overageStatus: "allowed"`). Y solo si `claude` sale con error. El texto del aviso se compara con `USAGE_LIMIT_PATTERN`. Un agente que escribió «usage limit» y falló por otra cosa no se quedó sin cuota.

**Hasta cuándo** (`limitResetOf`). En orden: el reset que dio Claude Code (el `resetsAt` del `rate_limit_event` rechazado, o el `|<epoch>` del aviso viejo); el reset de la ventana que nombra el aviso («session limit» es la de 5 h, «weekly limit» la semanal); el de la ventana más llena de la última medición, la de la corrida antes que la guardada. Solo cuentan los resets que todavía no pasaron. Sin nada de eso, una hora desde ahora, marcada como estimada (`limitResetEstimated`). El agente lo devuelve como `quota_exhausted` con ese `resetAt`, y `runAgentTask` como `AgentQuotaError`.

**Volver a probar** (#906, `platform/integrations/claude/probe.ts`). Mientras la cuenta está sin cuota no arranca ninguna corrida, y sin corridas nadie la vuelve a medir: un límite que se reinició por fuera (otro plan, uso extra) no se veía hasta el reset que ronin tenía. _Volver a probar_, en Ajustes → Claude, encola un worker (`domains/workspaces/quota-probe-worker.ts`) que corre en el runner la corrida más chica: `claude -p` con haiku, sin herramientas, en un directorio vacío, con el token de la cuenta si tiene, si no con su login. No pasa por el registro de cuotas antes de arrancar (es justo lo que quiere medir). Su `rate_limit_event` se guarda como el de cualquier corrida (`spawnClaude` espera a guardarlo antes de terminar), y si respondió la cuenta queda `available` aunque no lo haya mandado. Lo que encontró queda en el uso de la cuenta como `probe` (`available`, `exhausted` o `failed` con el motivo), que la página lee hasta que aparece. Los bloqueos `quota_exhausted` se resuelven en el próximo tick (`settleQuotaBlocks`).

**Una cuenta sin sesión** (#921, `platform/agents/agent-login.ts`). Un token de Claude que venció o se revocó, o una sesión de Codex que ya no se renueva, dejaba cada corrida fallando como cualquier otra, una detrás de otra, sin decir que había que volver a iniciar la sesión. Ahora el adaptador del agente lo reconoce en lo que dice su CLI y lo anota en el registro de cuotas, en el recurso de la cuenta, como agotada con `reason: 'login'`: todo lo que espera cuota espera también esto, sin gastar intentos, y con el modelo propio el bloqueo `quota_exhausted` dice que perdió su sesión. El tablero lo muestra en cada trabajo que espera (_Espera que se vuelva a iniciar sesión_, con el `hint` del agente) y en la barra de estado (_sin sesión_), y se avisa una vez por pérdida, por correo, a quien recibe los bloqueos. Nadie le dice a ronin que la sesión volvió: vuelve a probar cada 30 minutos, y la primera corrida que funciona la libera. Un token nuevo de Claude en Ajustes, o `connections signed-in` después de `codex login` (`scripts/local.sh codex-login` lo corre), la liberan en el momento.

#### 15.6.1 Registro de cuotas (`platform/quotas/quotas.ts`)

Un solo lugar que sabe, por recurso, si hay cuota (`available`), si se agotó (`exhausted`) o si nunca se midió (`unknown`), y cuándo vuelve. Lo alimenta lo que ronin ya ve, sin pedirle nada a nadie. El registro no conoce ninguna integración (#501, S3): cada una calcula su cuota y la escribe bajo un recurso `<tipo>:<nombre>` propio; el registro la guarda, la lee y la usa para la compuerta. Las reglas de Claude están en `platform/integrations/claude/quota.ts`, y las de la API de GitHub y de Actions en `platform/integrations/github/quota.ts`:

| Recurso                | De dónde sale                                                                                                                                                                                                                                                                                                                                                                                 | Hasta cuándo                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `claude:<cuenta>`      | Cada medición de `claude_usage` (§15.6): el `rate_limit_event` de una corrida y la corrida que cortó el límite. La cuenta se nombra como la conexión de agente que la API crea al arrancar (`claude:<cuenta>`, `domains/model/bootstrap.ts`).                                                                                                                                                 | La ventana que se agotó.                                                 |
| `github-api:<login>`   | `X-RateLimit-Remaining`, `-Limit`, `-Reset` y `Retry-After` de cada respuesta a `githubFetch` y `callGithubApi`; el `RATE_LIMITED` de GraphQL; el texto de `gh` cuando corre como proceso, sin headers (`github/rate-limit.ts`). Cuentan los límites de REST y de GraphQL, no el de búsqueda. Solo el token de ronin: el de una persona tiene su propio límite y nada de ronin espera por él. | `Retry-After`, o `X-RateLimit-Reset`. Sin headers, 15 minutos, estimado. |
| `actions:<owner/repo>` | Un job que GitHub no corrió por facturación: `getFailedChecks` en el tick.                                                                                                                                                                                                                                                                                                                    | El 1 del mes siguiente, 00:00 UTC.                                       |

- **La lectura:** `quotaFor(recurso)` y `listQuotas()` devuelven `{ kind, name, state, resetAt, resetEstimated, source, measuredAt }` y los detalles que guardó la integración, sin leerlos: la ventana (`window`) de Claude, `remaining` y `limit` de la API de GitHub, `hostedBy` de Actions. Una cuota agotada cuyo `resetAt` pasó vuelve a `available` sin que nadie lo escriba. Lo que decide si algo se lanza es solo `exhausted`: lo que nunca se midió no frena.
- **La escritura:** un límite se escribe en el momento; una medición con llamadas de sobra, a lo sumo cada 5 minutos por proceso. Una llamada que pasa después de un límite lo limpia. Escribir nunca hace fallar la llamada que lo vio.
- **Dónde:** en la tabla `quotas` (un documento por recurso, migración `0024_quotas`).
- **Un límite de la API de GitHub es pasajero:** `isTransientGhError` cuenta el primario («API rate limit exceeded», `RATE_LIMITED`) como el secundario, así que no gasta un intento. `GithubApiError` trae `resetAt` cuando GitHub lo dijo.
- **Se ve** en la barra de estado: cada cuenta sin cuota dice hasta cuándo, con la ventana en el tooltip, y la API de GitHub o los minutos de Actions de un repo aparecen solo mientras están agotados. En la página de Claude de un workspace, la fila _Uso ahora_. En la columna de contexto de un ítem de un repo sin cuota, _Espera cuota de Claude_ con la hora.

**La compuerta** (`platform/quotas/gate.ts`). Lo que lanza un agente pregunta primero; el planificador de S3 va a usar la misma pregunta (`canLaunch(recurso)`).

- **Un solo lugar:** `runAgentTask` llama a `requireClaudeQuota()` antes de preparar nada, así que una tarea que espera no deja worktree ni registro de corrida. Tira el mismo `AgentQuotaError` que una corrida cortada, con `gated`, `resetAt` y la ventana: cada flujo reacciona igual a los dos casos. El log lo dice una vez por cuenta y reset (`noticeOnce`), no en cada tarea ni en cada tick. Si no puede leer el registro, deja pasar.
- **Antes de contar:** los flujos que cuentan intentos o ponen un estado antes de correr preguntan antes (`quotaWait()`): `fix-e2e` no cuenta el intento ni la firma, un spec asignado no se mergea (espera listo). Si la corrida se corta, `fix-e2e` descuenta el intento.
- **Los estados en GitHub:** `postQuotaWait` pone el estado en _pending_ con «Espera cuota de Claude: se retoma …», una vez por commit, contexto y reset. Lo usan la review interna, la review externa, `fix-findings`, todos con el contexto `ronin/review` (#836), y la conversación del spec. Nunca queda en rojo.
- **La review interna** sin cuota no se marca fallada ni queda en verde «no corrió»: el commit sigue pendiente, corre cuando vuelve la cuota, y el auto-merge la espera. Solo una falla real sigue el camino de #491.
- **El plan de un spec** cortado por la cuota deja el issue sin slices. El planificador lo reconoce por los links al spec del cuerpo (`specPathsOf`) y vuelve a correr el plan, en vez de bloquear por «checklist vacío».
- **Los workers por documento** (pedidos del portal, reuniones) no se relanzan mientras la cuenta de su repo está sin cuota (`waitsForQuota` en `platform/workers/tracked.ts`). Un pedido del portal queda donde estaba (`thinking`, `minor`, `reproducing`) y la persona lee una vez cuándo se retoma, sin tener que escribir de nuevo; un prototipo o una reproducción sin cuota no pasan al equipo. Una reunión vuelve a `pending`.
- **La exploración nocturna** no arranca sin cuota y no gasta la noche: arranca más tarde si vuelve. Una corrida que se corta guarda lo encontrado (#382).
- **Novedades:** sin cuota no se toma ninguna entrada; una cortada devuelve el intento y no manda email.
- **Lo que pide una persona y corre una sola vez** (resolver conflictos, presentar un PR, sus preguntas, prototipar o explorar desde un comando) responde con el mensaje del error, que dice cuándo vuelve la cuota, para pedirlo de nuevo. El asunto del commit de exploración tiene su texto de respaldo.
- **Minutos de Actions:** no frenan a los agentes; un job que no corrió por eso no cuenta como falla.
- **En el modelo propio** (#501): cuando el tick espera la cuota para un trabajo, o se la corta una corrida suya, el tick le abre un bloqueo `quota_exhausted` en el modelo (`domains/model/quota-blocks.ts`). Trae la cuenta en `detail`, y en `unblock` el reset (`resolveAt`), el recurso del registro y, si la hay, la ventana. Cuando la espera es de un PR, el evento lo nombra. Otra espera con el mismo reset no escribe nada; con un reset más tarde, lo corre. Al empezar cada tick, `settleQuotaBlocks` resuelve los que llegaron a su reset (`resolveDueBlocks`) y los de una cuenta que el registro ya da con cuota. La importación no lo compara, porque GitHub no lo muestra. Por ahora solo anota lo que hace el tick, que espera igual. Cuando los trabajos se asignen a un agente (S4), su responsable decide con este bloqueo si espera o pasa el trabajo a otro agente.
- **API de GitHub:** sin llamadas, el tick de un repo y sus eventos no recorren nada hasta el reset (`githubWait`), y lo dicen una vez.

#### 15.7 Motivo de bloqueo y cola

- **Motivo.** `notifyBlocker`, por donde pasan todos los bloqueos, lo guarda en el estado local del repo antes del email: `blocks[<número>] = { reason, url, prUrl, excerpt, at }`, con el número sacado de la URL del issue o PR. El tablero lo muestra solo mientras el ítem tenga `ronin:blocked`, así que no hace falta borrarlo al destrabar. Las entradas de más de 180 días se podan. Un bloqueo de un release (una entrada de Novedades que no se pudo escribir) no se guarda, porque no lleva label.
- **Cola.** Mientras un job espera un cupo, `withSlots` (`platform/locks/locks.ts`) deja una fila en `lock_waits` con el tipo de job, su etiqueta, el repo y desde cuándo. La borra apenas consigue el cupo. Una fila cuyo lease venció se ignora.

#### 15.8 Datos de GitHub (`apps/api/dashboard/items/github.ts`)

Por repo, de GitHub:

- Todos los issues abiertos (`listOpenIssues`), para buscarlos y delegarlos.
- Todos los PRs abiertos, con cada check (`listOpenPrsWithChecks`), y los issues que cierra cada uno.

A eso se suman los motivos de bloqueo, las previews arriba y **los trabajos de ronin, del modelo** (#501, B5; `items/works.ts`): los abiertos (ni hechos ni descartados) del proyecto del repo, con su clave, el enlace a su tracker, su estado (en curso o en review, bloqueado mientras tenga un bloqueo que una persona tiene que destrabar, el mismo que refleja el tracker) y sus tareas, cada una con el PR de su cambio. No vienen de los labels ni del checklist del issue, que son solo su reflejo. En modo personal el modelo tiene solo lo delegado (#592), así que el tablero no filtra nada aparte.

El servidor hace la primera lectura de cada repo (GitHub y Linear) al arrancar (`warmDashboard`), para que la primera visita después de un reinicio no la espere. Cada repo se vuelve a leer a los 60 segundos (fijo en el código), o antes si una corrida suya empezó o terminó después de la última lectura. Mientras tanto se muestra la lectura anterior, así que varias pestañas abiertas no multiplican las llamadas. La barra lateral nunca espera una lectura entera del repo, salvo la primera (ver «Después de escribir», más abajo). Si GitHub falla, se conserva la última lectura con el error, que la página muestra, y las corridas locales se siguen viendo. Las previews y los trabajos no entran en esa caché: las previews son archivos de esta máquina y se leen en cada pedido, así que una preview que terminó de preparar sus datos ofrece su URL en el siguiente refresco; los trabajos son una consulta a la base, y un cambio del modelo se ve en el siguiente refresco. Si la base falla, la barra lateral sigue con lo de GitHub, sin los trabajos, y el log lo dice.

`items/list.ts` arma los ítems de la barra lateral con eso y con las corridas: estado, lo que espera cada issue, slices, el PR que avanza y su preview.

**La ficha** (`items/detail.ts`) se lee aparte, solo cuando alguien abre un ítem: la descripción del issue y la del PR, con los labels y, en un PR, sus ramas y si tiene conflictos. Los dos salen de una sola consulta GraphQL (`getItemDiscussions`, #368), con lo mismo que `getDiscussion`, que antes eran `gh issue view`, `gh pr view`, los hilos y, en un issue cerrado, cómo se cerró. Trae los últimos 50 comentarios del ítem, sin los comentarios de review de línea. Qué es cada número sale de la lectura del repo en caché:

- **Un issue** trae el PR de su slice que avanza.
- **Un PR de una slice** trae su issue de tracking, por el checklist o por la rama `ronin/<issue>/…`.
- **Lo que GitHub no lista** (el PR de una persona, un issue cerrado) usa lo que dicen sus corridas.
- **Un trabajo de otro tracker** (#501, B5b; un id `<workspace>/ENG-12`) se busca entre los trabajos abiertos de los repos que la persona ve. Su pestaña _Issue_ sale del contrato de issues (`get` y los últimos 50 `comments`), con su clave y el enlace al tracker; su PR, de GitHub como siempre. No tiene cuadro para comentar: comentar con la cuenta de la persona en ese tracker espera a #617, y la pestaña lo dice. Sus acciones son las de su PR y, sin texto, _Destrabar_, _Marcar como hecho_ y _Descartar_ (B5c, 15.11). Desde B6d, la barra lateral suma, por cada workspace cuyos issues son de otro tracker, sus issues abiertos que el modelo no tiene (`GET /api/tracker`, `openWorks` del contrato, cada minuto). _Delegar a ronin_ pide el repositorio entre los del workspace (`POST /api/tracker/<workspace>/delegate`): `adoptTrackerWork` crea el trabajo en el proyecto de ese repositorio, con la clave, el título y la descripción del tracker y la referencia a su issue, y `ModelWrites.delegate` lo deja en `ready`. Al abrir su PR, el outbox le pone en el tracker un enlace al cambio (`issues.linkChange`, el adjunto de Linear).

- **Un PR vinculado a mano** (#945): en un issue de JIRA sin PR, _Vincular un pull request_ elige uno de los PRs abiertos del repo que no son de otro trabajo. Si el modelo no tiene el issue, `adoptTrackerWork` lo suma en `new`, sin delegarlo. `linkPr` (`domains/model/linked-changes.ts`) hace del PR el cambio del trabajo, con `changes.linked_by`, y encola `issues.linkChange`; no refleja el estado del trabajo, para no mover la incidencia. El tick (`steps/linked.ts`) lee el estado de cada PR vinculado abierto: mergeado, el cambio pasa a `merged` y el outbox manda `issues.advance`, que en JIRA toma la primera transición hacia adelante (`nextTransition`: una categoría más, o de en curso a la de revisión; nunca a una cancelada); cerrado, solo se cierra. _Desvincular_ deja el cambio sin trabajo y manda `issues.unlinkChange`.

La caché es la misma idea que la de los repos: 60 segundos, o antes si una corrida del ítem empezó o terminó después. Una ficha que nadie abre en 30 minutos se olvida.

**Después de escribir (#368).** Las cachés del tablero (el repo, la ficha, los archivos de un PR, lo de cada persona en Archivos y la exploración) son una sola pieza, `platform/cache/read-cache.ts`. Cada entrada lleva etiquetas: el repo y `<repo>#<número>` de cada issue o PR que muestra. Después de una acción del tablero, lo que cambió no se borra:

- **La ficha y los archivos del ítem** se vuelven a leer en el momento de escribir. El siguiente pedido de la persona espera esa lectura, que ya está en camino, así que ve lo que hizo. Los otros ítems del repo no se tocan.
- **Un comentario** entra en la ficha tal como se publicó (`addDetailComment`), y la lectura que lo confirma corre sin que nadie la espere.
- **El repo** se vuelve a leer en segundo plano, y la barra lateral sirve la lectura anterior mientras tanto. Un issue creado desde el tablero entra antes en la lista (`updateGithub`), así se puede abrir enseguida. Aprobar una reunión espera su lectura, porque crea issues que se abren después.
- **Lo de cada persona en Archivos** (`/files/mine`: los archivos vistos y su revisión pendiente) se guarda por persona y PR, y se vuelve a leer cuando esa persona escribe algo en el PR. Una decisión y lo que se suma a la revisión escriben con esa revisión guardada, sin pedírsela antes a GitHub (`items/pending.ts`, #504). Si GitHub la rechaza antes de que se haya escrito nada, se lee de nuevo y se intenta una vez más. Una decisión sin revisión pendiente no hace esperar la relectura.
- **Abrir la ficha de un PR lee por adelantado** (`warmFiles` en `items/service/context.ts`, `warmPrFiles` en `files.ts`, #504) sus archivos y lo de la persona, en segundo plano y en las mismas cachés: Archivos, la barra de decisión y una decisión (`knownPending`) ya lo encuentran. Solo lee lo que no está guardado: la ficha se vuelve a pedir cada 30 s, y eso no tiene que mantener al día los archivos de un PR en el que nadie abre Archivos.

Una lectura que ya estaba en camino cuando se escribió nunca queda como la última: puede haber empezado antes del cambio.

**Los webhooks también (#368).** El servidor de webhooks y el tablero son el mismo proceso. Un `issues`, `pull_request`, `issue_comment`, `pull_request_review`, `pull_request_review_comment` o `check_suite` vence lo que el tablero tiene de ese issue o PR (`items/freshness.ts`). Lo que alguien tiene abierto (pedido en los últimos 2 minutos) se vuelve a leer en el momento, sin que nadie lo espere; lo demás queda vencido para su próximo pedido. Si llega una ráfaga mientras una lectura está en camino, se suma una sola lectura más, no una por webhook.

**La escala de espacios (#683).** Todo `margin`, `padding` y `gap` del tablero usa un token de `:root` en `app.css`: `--s-1` 4px, `--s-2` 8px, `--s-3` 12px, `--s-4` 16px, `--s-5` 24px, `--s-6` 32px, `--s-7` 48px. Un borde de 1–2 px es la única excepción. El ritmo:

- **en un campo:** de la etiqueta al control, `--s-2`; del control a su ayuda, `--s-1`;
- **en un formulario:** entre campos, `--s-4`; de los campos a los botones, `--s-5`; entre botones, `--s-2`;
- **en una fila de tarjeta:** `--s-4` arriba y abajo y `--s-5` a los lados; del título a la descripción, `--s-1`;
- **en una página:** del título de una sección a su tarjeta, `--s-3`; entre secciones, `--s-6`;
- **avisos y formularios:** un aviso dentro de una tarjeta lleva su margen y no va de borde a borde; cada campo lleva su etiqueta visible, no solo el placeholder.
- **un diálogo:** relleno `--s-5`; del texto de ayuda a los campos y entre campos, `--s-4`; de los campos a los botones, `--s-5`.

Todo el tablero la sigue: `test/style/spacing.test.ts` falla si un `margin`, `padding` o `gap` de `app.css` usa px fuera de un borde de 1–2 px. Los selectores llevan todos la misma flecha, con el mismo margen que su texto.

**Lo que termina en otro proceso (#641).** Una corrida termina en el runner, y en modo personal la sonda ve lo que cambió en GitHub. Los dos lo avisan por el bus de eventos (`platform/events/bus.ts`), y la API, que lo escucha, vence lo de ese ítem antes de que el tablero lo pida (`applyLiveEvent` en `items/freshness.ts`):

- **Un comando que terminó** (`command` en `done` o `failed`): la ficha, los archivos y la exploración de su número, como después de escribir (el siguiente pedido espera la lectura), y el repo en segundo plano. Antes, la primera lectura después de la corrida devolvía lo de antes (los conflictos que la corrida acababa de resolver).
- **Lo que vio la sonda** (`github`, con el repo y los números que pudo saber: el issue o PR de arriba de la primera página y los PRs de ronin cuya línea cambió): lo mismo para esos números. Un PR que GitHub termina de calcular si se puede mergear después de un push cambia su línea, así que también llega.

El tablero escucha los mismos eventos (`listenLive` en `shell/state/routes.ts`) y, si el ítem abierto es de ese repo, vuelve a leer su ficha y, si Archivos está abierto, sus archivos.

**Optimista en el tablero (#368).** Lo que se hace desde el tablero se ve en el momento, como algo en camino, y se deshace si GitHub no lo toma:

- **Comentar**, en la conversación o en una ficha, y **una acción** que comenta: el comentario aparece al final, con _enviando…_, y queda hasta que una lectura del ítem lo trae (por su URL, o por quién escribió qué; `shell/pending.ts`). Si falla, sale de la conversación y el texto vuelve al cuadro o al diálogo, con el motivo.
- **Una decisión** (aprobar, ajustar, cerrar) y **una revisión**: el panel se cierra, la ficha dice que va en camino y, al aprobar o pedir cambios, los chips del PR ya lo muestran. Los botones de decisión esperan hasta que GitHub responde. Si falla, se deshace y el panel vuelve con el texto.
- **En Archivos**, comentar ya, responder, resolver o reabrir, y borrar un comentario de la revisión pendiente cambian lo leído en el momento (`setQueryData`) y vuelven a como estaba si falla. Sumar o editar comentarios de la revisión pendiente espera, como antes: solo los ve la persona.

Lo que sigue esperando: las acciones de una ficha en su diálogo (desarrollar, finalizar la revisión), cuyo comentario arma el servidor, y crear un issue.

#### 15.9 API

Todo, salvo los webhooks y `/api/auth/*`, pide sesión. Las rutas pasan a Hono de a un grupo (#235, etapa 6): cada grupo vive con su dominio (`apps/api/dashboard/portal.ts`, `domains/meetings/routes.ts`, `domains/deploys/routes.ts`, `domains/metrics/routes.ts`, `apps/api/dashboard/explorations.ts`, `domains/workspaces/routes.ts`, `apps/api/dashboard/runs.ts` e `apps/api/dashboard/items/routes.ts`, con lo que leen en `apps/api/dashboard/items/service.ts`) y `apps/api/routes.ts` los monta; `apps/api/http/dashboard.ts` solo le entrega cada pedido. Las rutas y lo que devuelven no cambian:

| Ruta                                                              | Qué devuelve                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/snapshot`                                               | Los ítems, las apps que se exploran (con su PR y si se están explorando), si la sesión puede desplegar (`despliegues`), el uso de cada cuenta, los cupos, la cola, el último tick, las previews, el estado de la lectura de GitHub y el vocabulario de cada repo (`vocabulary`, #611) |
| `GET /api/today`                                                  | Las corridas de las últimas 12 horas y los totales de hoy y de ayer                                                                                                                                                                                                                   |
| `GET /api/items/<id>`                                             | Las corridas de un ítem en los últimos 14 días                                                                                                                                                                                                                                        |
| `GET /api/items/<id>/detail`                                      | Su ficha: el issue y el PR con los comentarios del ítem, y las acciones que se le pueden pedir, cada una con el comentario que dejaría                                                                                                                                                |
| `POST /api/items/<id>/actions`                                    | Pide una de esas acciones: `{ action, text?, app? }` (15.11)                                                                                                                                                                                                                          |
| `POST /api/repos/<owner>/<repo>/issues`                           | Crea un issue a nombre de la persona y, si se pide, se lo delega a ronin o le pide un spike o un spec: `{ title, body, after, app?, instruction? }` (15.11.1)                                                                                                                         |
| `GET /api/explorations`                                           | Cada app que se explora, con las fichas de su PR contadas, la última corrida y la próxima de la noche (15.12)                                                                                                                                                                         |
| `GET /api/explorations/<owner>/<repo>/<app>/runs`                 | Sus corridas de los últimos 14 días, cada una con sus agentes                                                                                                                                                                                                                         |
| `GET /api/explorations/<owner>/<repo>/<app>/inventory`            | Sus funciones y qué charters ya se les aplicaron, de `inventory.yml`                                                                                                                                                                                                                  |
| `POST /api/explorations/<owner>/<repo>/<app>/run`                 | La explora ahora: `{ maxFunctions, hours, tonight }`; 409 si el repo ya está explorando (15.12)                                                                                                                                                                                       |
| `GET /api/items/<id>/exploration`                                 | Las fichas de un PR de exploración abierto, leídas en partes, con su hilo (15.12)                                                                                                                                                                                                     |
| `POST /api/items/<id>/exploration/actions`                        | Comenta en una ficha: `{ action, ficha, text, redo? }` (15.12)                                                                                                                                                                                                                        |
| `POST /api/items/<id>/exploration/general`                        | Un comentario general en el PR: `{ text }` (15.12)                                                                                                                                                                                                                                    |
| `POST /api/items/<id>/exploration/approve`                        | Aprueba el PR: `{ text? }` (15.12)                                                                                                                                                                                                                                                    |
| `GET /api/items/<id>/files`                                       | Los archivos del PR del ítem con su patch, y sus hilos de review (15.14)                                                                                                                                                                                                              |
| `GET /api/items/<id>/files/content?path=`                         | Uno de esos archivos en el head del PR, para mostrar más líneas                                                                                                                                                                                                                       |
| `GET /api/items/<id>/files/mine`                                  | Lo que la persona marcó como visto y su revisión pendiente                                                                                                                                                                                                                            |
| `POST /api/items/<id>/files/actions`                              | Comenta, responde, resuelve, marca visto o maneja la revisión: `{ action, … }` (15.14)                                                                                                                                                                                                |
| `POST /api/items/<id>/decision`                                   | En un PR abierto de ronin que no es draft (o en su spec, aunque lo sea): `{ decision: approve \| adjust \| close, text?, closeIssue? }` (15.15)                                                                                                                                       |
| `GET /api/runs/<runId>`                                           | El transcript de una corrida                                                                                                                                                                                                                                                          |
| `GET /api/runs/<runId>/stream`                                    | Lo que se le agrega, por _server-sent events_, hasta que termina                                                                                                                                                                                                                      |
| `GET /api/requests`                                               | Los pedidos del portal de los repos que ve la sesión, con a quién espera cada uno (§16.11)                                                                                                                                                                                            |
| `GET /api/requests/<n>`                                           | Uno: la conversación, el veredicto, los prototipos, su actividad y sus corridas                                                                                                                                                                                                       |
| `GET /api/requests/<n>/img/<archivo>`, `/prototipo/<ronda>`       | Una imagen del pedido, por el nombre que tiene en él, y el diff de un prototipo                                                                                                                                                                                                       |
| `GET /api/deploys`                                                | Solo admins: cada repo con `deploy`, con lo mergeado sin desplegar (un cambio por PR) y sus últimos releases con el estado de su workflow (§18)                                                                                                                                       |
| `POST /api/deploys/<owner>/<repo>/plan`                           | Solo admins: qué llevaría un release, sin publicarlo: `{ tag, prs: 'all' \| [n…], prerelease? }`, con sus problemas en palabras y su `fingerprint`                                                                                                                                    |
| `POST /api/deploys/<owner>/<repo>/publish`                        | Solo admins: lo publica: lo mismo, más `{ title?, notes?, fingerprint? }`; 409 con el plan nuevo si algo cambió o no se puede                                                                                                                                                         |
| `GET /api/meetings`                                               | Las reuniones de los repos que ve la sesión, con lo que ronin propuso de cada una (§17)                                                                                                                                                                                               |
| `POST /api/meetings`                                              | Sube las notas de una reunión: `{ repo, title?, at?, link?, text? \| file: { name, data } }`, el archivo como data URL; ronin la lee en seguida                                                                                                                                       |
| `GET /api/meetings/<n>`                                           | Una: el texto de sus notas, sus propuestas, lo creado, su actividad y sus corridas                                                                                                                                                                                                    |
| `GET /api/meetings/<n>/original`                                  | El archivo tal como se subió, siempre como descarga                                                                                                                                                                                                                                   |
| `POST /api/meetings/<n>/retry`                                    | La lee de nuevo, después de una lectura que falló                                                                                                                                                                                                                                     |
| `POST /api/meetings/<n>/approve`                                  | Crea lo que la persona eligió, con sus cambios: `{ items: [{ id, title?, body?, lead?, project?, cycle? }] }` (§17.4)                                                                                                                                                                 |
| `POST /api/meetings/<n>/discard`                                  | Descarta lo que queda de ella                                                                                                                                                                                                                                                         |
| `POST /api/meetings/<n>/messages`                                 | Le pide a ronin un ajuste de lo propuesto: `{ text }` (§17.3); 409 si ya no se puede ajustar                                                                                                                                                                                          |
| `GET /api/portal-admin`                                           | Solo admins: las cuentas del portal de pedidos y las aplicaciones que se pueden dar (§16.2)                                                                                                                                                                                           |
| `POST /api/portal-admin/users`, `/users/<id>`, `/users/<id>/link` | Solo admins: crea una cuenta y manda la invitación, la cambia o manda otro enlace para la contraseña                                                                                                                                                                                  |
| `GET /api/evidence/<owner>/<repo>/<sha>/<ruta>`                   | Una captura que publicó ronin (§11.5), leída del clon del repo de producto                                                                                                                                                                                                            |

En la ficha, las imágenes de los comentarios son enlaces, salvo las capturas que publicó ronin. El enlace de GitHub de una captura (`evidenceUrl`) solo carga con sesión de GitHub, y un `<img>` del tablero no la lleva. Por eso el servidor la lee de su propio clon con `git cat-file`: `publishEvidence` la commitea ahí antes del push. Solo sirve imágenes y solo de commits de la rama `ronin/evidence`. Si el sha no está, hace un `fetch` de esa rama, como mucho uno por minuto por repo. Si la imagen no carga, vuelve a ser el enlace `[imagen]`.

#### 15.10 Activarlo

1. Completar en `.env` `DASHBOARD_SESSION_SECRET` (`openssl rand -hex 32`), `DASHBOARD_ADMINS` y `DASHBOARD_URL` (por ejemplo `https://<host>.<tailnet>.ts.net:8443`).
2. `pnpm build && pnpm server:setup`. `server:setup` instala `ronin-server` (y desinstala el `ronin-webhook` de antes si lo encuentra) y publica el 8443 en la tailnet.
3. `pnpm accounts invite <usuario> <correo> --admin`: la cuenta del primer admin y el enlace para su contraseña (15.3).

#### 15.11 Acciones (`apps/api/dashboard/items/actions.ts`)

Desde la ficha se le piden a ronin los comandos que hoy se piden comentando en GitHub. El botón _Acciones_ muestra solo los que aplican al ítem en ese momento:

| Acción                                | Igual que                                                                            | Cuándo aparece                                                                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resolver conflictos                   | `/resolve-conflicts`                                                                 | PR abierto. Se destaca si tiene conflictos con su base                                                                                                                                                                                                 |
| Relanzar los checks fallidos          | _Re-run failed jobs_ (`POST …/actions/runs/{id}/rerun-failed-jobs`, como la persona) | PR abierto con un check fallido. Sin comentario                                                                                                                                                                                                        |
| Levantar o actualizar la preview      | `/preview [app] <qué preparar>`                                                      | PR abierto. Lleva un texto opcional. Con varias apps en el manifiesto, se elige la app: viene marcada la que está arriba o, si no hay ninguna, la única que cambia el PR                                                                               |
| Bajar la preview                      | `/preview stop`                                                                      | Hay una preview arriba                                                                                                                                                                                                                                 |
| Activar o desactivar el auto-merge    | `/auto-merge`, `/auto-merge off`                                                     | Según si el PR tiene `ronin:auto-merge`                                                                                                                                                                                                                |
| Destrabar                             | Volver a `ronin:in-progress`, con la respuesta si hay                                | Issue con `ronin:blocked`, en cualquier pestaña. El texto, la respuesta, es opcional                                                                                                                                                                   |
| Reintentar o Descartar las escrituras | No hay (`unblockWrites`, #501)                                                       | Issue o PR con un bloqueo `write_failed` o `write_expired` en el modelo, en cualquier pestaña y en la franja _No salió a GitHub_ (`stuckWrites` en el detalle, `domains/model/stuck-writes.ts`). Directas: quedan como comando, a nombre de la persona |
| Delegar a ronin                       | Asignarle el issue a `@ronin-agent`                                                  | Issue abierto que ronin no gestiona (sin el label `ronin`). Se destaca. Lleva un contexto opcional                                                                                                                                                     |
| Investigar (spike)                    | `/spike <app> <qué investigar>`                                                      | Igual que _Delegar_, en un repo con `ronin.app.json`. Se elige la app y lleva un texto opcional                                                                                                                                                        |
| Marcar como hecho                     | _Close as completed_                                                                 | Un trabajo de ronin que ya empezó (en curso o en revisión), al final de la lista. Lleva un motivo opcional                                                                                                                                             |
| Descartar                             | _Close as not planned_                                                               | Cualquier trabajo de ronin, al final de la lista. Lleva un motivo opcional                                                                                                                                                                             |
| Cerrar el issue                       | _Close as not planned_                                                               | Issue abierto que ronin no gestiona, al final de la lista. Lleva un motivo opcional                                                                                                                                                                    |

En un issue, las acciones de PR van al PR de su slice que avanza ("Resolver conflictos en #849").

**Con el teclado.** `M` abre y cierra el menú, con el foco en la primera acción. Con el menú abierto, `1`–`9` piden esa acción, `j`/`k` (o `↓`/`↑`) se mueven y `↵` pide la que tiene el foco; `Esc` lo cierra. Cada acción muestra su número, y `?` las lista.

**Cómo corre.** El tablero escribe el comando como la persona, con su token (`platform/github/github-as-user.ts`): `@ronin-agent /resolve-conflicts`, o `@ronin-agent /preview` con lo que hay que preparar en las líneas de abajo, que el parser de `/preview` también lee. Desde ahí es un comentario como cualquiera: llega su webhook, ronin le pone 👀 y lanza el worker, que lo responde. GitHub muestra quién lo pidió. Destrabar comenta la respuesta como la persona, si hay una, y ronin le pone `ronin:in-progress` al issue; si GitHub rechazó el comentario, el label no se toca.

_Delegar a ronin_ deja el contexto, si lo hay, como un comentario común de la persona, sin mencionar a ronin (una mención se leería como un pedido aparte). Después lo delega en el modelo (`delegateIssue`, en todos los modos desde B5c de #501): le pone `ronin` y `ronin:issue-fix`, lo suma al modelo si no está (`adoptRepoIssue`) y deja el trabajo en `ready` (`ModelWrites.delegate`), y el tick, despertado ahí mismo, lo arranca (`discoverDelegatedIssues`, que deja afuera el issue de seguimiento de un spec) y `fix-issue` lee el issue con sus comentarios. Si la identidad de ronin en el tracker es una cuenta que se puede asignar (`actor.profile === 'service_account'`), la misma transacción encola `issues.assign` a esa cuenta, a nombre de la persona. Una App (#610) no se puede asignar, y en modo personal la cuenta es la del dev: ahí solo cambian los labels. Asignar el issue a `@ronin-agent` a mano en GitHub no se lo pasa desde #838: nada lo trae al modelo. Si no queda claro qué hacer, pregunta en el issue y lo bloquea sin tocar código. _Investigar_ y _Prototipar_ comentan el comando con la app y el texto en una sola línea, como _Nuevo issue_ (15.11.1). La preview, con la app en la línea del comando y el texto abajo.

_Marcar como hecho_ y _Descartar_ (B5c) dejan el motivo, si lo hay, como un comentario común de la persona, y después cierran el trabajo en el modelo (`ModelWrites.close`): pasa a `done` o `discarded`, se resuelven sus bloqueos abiertos y se suelta su runner, a nombre de la persona. El tracker lo refleja por el outbox, cerrado como _completed_ o _not planned_, con la identidad de ronin. Sus cambios abiertos quedan abiertos. Una corrida que seguía en él termina, y lo que escribe después del estado del trabajo (`state`, `blocked`, `unblock`) se deja afuera (`closedBy`), así no lo vuelve a abrir. `done` necesita un trabajo que empezó: desde `new` o `ready`, la acción responde 409 y sugiere descartarlo.

En un trabajo de otro tracker (la ficha de B5b), _Destrabar_, _Marcar como hecho_ y _Descartar_ van sin texto ni comentario: el tablero no comenta allá hasta #617. Las acciones no llevan `target`, no son directas (no hay número para el comando) y escriben en el modelo por el issue del tracker (`WorkTarget`, un `ExternalRef`), sin importar nada.

_Cerrar el issue_, en uno que ronin no gestiona, deja el motivo, si lo hay, como un comentario común de la persona, y después lo cierra como _not planned_ con su token (`closeIssue`, el mismo de _Cerrar_ en un PR, 15.15). Si GitHub rechaza el comentario, no lo cierra. Si es el issue de un pedido del portal abierto, el motivo se guarda antes en el pedido (`noteClosing`, 16.6) y le llega a la persona como cuando se cierra su PR; si el cierre falla, se quita. El PR abierto del issue, si tiene, no se toca: para cerrar los dos está _Cerrar_ en el PR. Un issue de ronin cerrado en GitHub, fuera del tablero, pasa a `done` en el próximo tick (`finishClosedIssues`, §2), salvo que siga abierto el PR de una de sus slices. El motivo de un pedido del portal se guarda igual con _Marcar como hecho_ y _Descartar_.

**Las apps** salen del `ronin.app.json` de la rama base del repo (`worktreeBaseRef`), no del checkout, que puede estar en cualquier rama; si git no lo encuentra ahí, del checkout (`repoAppPaths`). Para la preview, el detalle de un PR trae sus archivos (`gh pr view --json files`, los primeros 100) y `appsTouched` dice qué apps cambia por su `path`, la misma regla que usa `/preview` sin app (§12).

Antes de #93, ronin comentaba _"**<login>** pidió `/x` desde el tablero"_ y lanzaba el worker en el momento. Ahora el worker espera al webhook, como cuando alguien escribe en GitHub, y si no llega lo levanta el tick.

**Antes de pedirla,** un diálogo muestra el comentario que va a quedar ("Comentás en #849 como oskr814"), renderizado y actualizado mientras se escribe. Abre con el foco en su texto, si lo lleva, y `Ctrl`/`⌘` + `↵` comenta. El servidor la valida contra la misma lista, armada con lo que leyó de GitHub. Si la acción ya no aplica, o le falta o le sobra el texto, responde 409 sin comentar nada. Si GitHub ya no acepta el token de la persona, responde 401 y la página pide volver a entrar.

**No están** `/fix-comments` (va con la revisión de un PR, 15.14), `/spec` ni `/explore` en un issue, aunque ahora que las acciones son comentarios sumarlos es agregarlos a la lista. Tampoco cancelar o reintentar una corrida, que necesitan coordinarse con los locks del tick.

**Pendiente:** cancelar y reintentar corridas, una vista de varios runners juntos y sacar el alias `/webhook`.

#### 15.11.1 Nuevo issue (#100, `apps/api/dashboard/items/new-issue.ts`)

Cada repo de la barra lateral tiene un botón **+** que abre _Nuevo issue_: título y descripción (markdown, con vista previa) y qué hacer después.

- **Cómo se crea:** en GitHub, a nombre de quien entró y con su token (`createIssue` en `platform/github/github-as-user.ts`, como las acciones de 15.11). No pasa por Linear: con la sincronización bidireccional aparece allá solo, y el botón sigue andando si se deja Linear.
- **Después de crearlo**, una de cuatro:
  - **Solo crearlo.**
  - **Delegar a ronin:** el issue se crea y se delega como con la acción _Delegar a ronin_ (`delegateIssue`, en todos los modos desde B5c).
  - **Pedir `/spike <app>`** o **`/spec <app>`:** un comentario a nombre de la persona, con una de las apps del `ronin.app.json` del repo (`repoApps`, que el snapshot manda en `apps`) y una instrucción opcional. Le llega a ronin por su webhook, como uno escrito en GitHub.
- **Con Linear,** dos selectores opcionales: el proyecto (los activos del equipo) y el ciclo (el actual y los que vienen). Salen de `teamPlanning`, que va con la lectura de Linear (15.13). El issue se crea igual en GitHub. La elección queda pendiente (`platform/linear/linear-assign.ts`) y el servidor la aplica en cuanto la sincronización crea el issue en Linear: reintenta durante 5 minutos, y lo que quede lo aplica el tick.
- **Al terminar:** la lectura del repo se descarta (`forgetGithub`), así el snapshot siguiente lista el issue, y la página abre su ficha.

`POST /api/repos/<owner>/<repo>/issues` con `{ title, body, after, app?, instruction? }`. Pasa por las mismas defensas que cualquier POST del tablero (origen, sesión, JSON). Un rechazo de GitHub (sin cuenta conectada, un 401 con un token vencido, o un 403/404 sin permiso) se explica igual que en 15.11.

#### 15.12 Exploraciones (#93, #155)

La página _Exploraciones_ junta lo que antes estaba repartido entre el PR fijo en cada repo, `/explore` en un issue y la corrida de la noche, que no se veía hasta que actualizaba el PR.

- **La lista (`/exploraciones`).** Cada app de `explore` en la configuración del repo con:
  - su estado: explorando ahora (con la función), fichas por decidir, esperando a ronin o sin PR;
  - el PR de su repo y cuántas fichas trae;
  - la última corrida y la próxima de la noche, o «solo a mano» para una app de `exploreNightlyOff` (#426): apagar la noche no la saca de la página.

  El PR es uno por repo (§11.7), así que un repo con dos apps muestra el mismo en las dos, aunque las fichas se cuentan por app. "Explorando" sale del agente en curso y, antes de que arranque el primero (la app tarda en levantarse), del registro de la corrida mientras el lock del repo está tomado (`liveRuns`).

- **La página de una app (`/exploraciones/<owner>/<repo>/<app>`).**
  - **Con un PR abierto,** es la página de ese PR con el encabezado de la app: la miga _Exploraciones / repo_, el PR, _Comentario general_, _Finalizar…_, _Explorar ahora_ y la próxima corrida. _Hoy_, _Abrir #N_ y las URLs del PR (`/<owner>/<repo>/pull/<n>`) llevan aquí.
  - **Sin PR,** una página que lo explica, con sus corridas y su inventario, y que pasa sola al PR cuando ronin lo abre.
- **Corridas.** Cada corrida de la app, de su registro (§11.8), con los agentes que corrieron durante ella:
  - quién la lanzó y cómo terminó: bien, falló o se cortó, con el error;
  - la duración y el costo, sumado de sus agentes;
  - las funciones con su charter y sus viewports, las fichas, las descartadas, el PR y la semilla;
  - el transcript de cada agente, que se abre ahí mismo.

  Solo cuentan los agentes de inventario, explorar y evaluar; rehacer un después o responder comentarios no es una corrida. Las de antes del registro se arman agrupando los agentes separados por menos de 30 minutos, sin quién la lanzó, semilla ni fichas.

- **Inventario.** Solo lectura, de `inventory.yml` en la rama del PR abierto (que cada corrida actualiza) o en la base: cada función con sus rutas y su prioridad (alta, excluida, retirada o nunca explorada), la última vez que se exploró y en qué viewports, una matriz con los 8 charters y la fecha de cada uno, y cuántas fichas tiene. Se edita en el repo.
- **Explorar ahora.** Un diálogo con:
  - la cantidad de funciones (de 1 a 10);
  - un tope de tiempo (1, 2 o 4 horas, o ninguno), que llega al worker como `until`;
  - _Cuenta como la de esta noche_, marcada por defecto (§11.8).

  Las funciones y los charters los sigue eligiendo ronin, como de noche (§11.4): elegirlos convertiría la exploración en una prueba dirigida (§11.1). La lanza cualquiera que vea el repo. El servidor llama a `launchExploreWorker` sin `trigger`, con el login en `by`, y responde 409 mientras el lock del repo está tomado o durante el minuto después de lanzar una, que es lo que tarda el worker en tomarlo. La app dice "arrancando…" hasta que el snapshot la ve explorando, y la corrida queda en _Corridas_ "a pedido de <login>". `/explore <app>` en un issue sigue funcionando.

**Las fichas.** En GitHub, un PR de exploración (§11.7) cuesta revisarlo: "Files changed" muestra cada ficha como diff de markdown, así que las capturas se ven abriendo archivo por archivo; `inventory.yml`, `knowledge.md` y `runs/` aparecen en el medio; y para decidir hay que comentar el archivo de cada ficha. La pestaña _Fichas_ de la página de la app es para eso.

- **La lista.** Las fichas que trae el PR (`findingsAddedOverBase`, como el digest), agrupadas por cómo están:
  - **Por decidir:** nadie la comentó.
  - **Esperando a ronin:** el último comentario es de una persona, y es nuevo o es una respuesta que lo menciona; los mismos que toma `pendingFeedback`.
  - **Respondidas por ronin.**
  - **Listas para aprobar.**
  - **Aprobadas** y **rechazadas,** según su archivo.

  Arriba, "Revisadas X de N" y filtros por tipo y por viewport. Abajo, las corridas del PR.

- **La ficha.** Leída en partes con `parseFindingBody` (`domains/explorations/output.ts`, el inverso de `renderFindingBody`):
  - Qué pasa y qué se esperaba.
  - El antes y el después lado a lado, con miniaturas si hay varias capturas del antes y una vista en grande (←/→ recorre las del antes). Si ronin rehízo el después, _ver la anterior_ muestra la que reemplazó, buscada en la historia del archivo aunque el título y el nombre hayan cambiado.
  - La propuesta.
  - Plegados: los pasos, la evidencia y el cambio borrador.
  - Su hilo, con una caja para comentar.
- **Navegación.** `j`/`k` pasa de ficha y la ficha abierta queda en la URL (`?f=backoffice/F-0017`). En el celular, primero la lista y después la ficha.
- **Decidir.** Cada acción es un comentario sobre el archivo de la ficha (`subject_type: file`), escrito como la persona: lo que escribiría en "Files changed". `domains/explorations/feedback.ts` lo lee como cualquier comentario en una ficha y no necesita la mención, porque un comentario nuevo en una ficha ya es feedback.

  | Botón                               | Lo que queda comentado                                                                                                                                                  |
  | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Rechazar (`r`), con motivos rápidos | `Rechazo esta ficha: <motivo>`                                                                                                                                          |
  | Pedir cambios (`c`)                 | el texto; con _Rehacer la captura del después_, suma `También hay que rehacer la captura del después.`                                                                  |
  | Pedir un issue aparte               | `Abrí un issue aparte: <texto>` (sale delegado a ronin, como el de una ficha)                                                                                           |
  | Preguntar, o la caja del hilo       | el texto tal cual                                                                                                                                                       |
  | Aprobar (`a`)                       | nada todavía: es una marca del navegador (`localStorage`) que la pasa a _Listas para aprobar_ y cuenta para el progreso; la ficha se aprueba de verdad al aprobar el PR |

  En una ficha ya rechazada o aprobada solo se puede preguntar o comentar. Mientras alguna espera a ronin, la página vuelve a leer las fichas cada 10 s en vez de cada 30.

- **Comentario general.** `@ronin-agent <texto>` en el PR, como la persona, para decidir sobre varias fichas a la vez o dejar en `knowledge.md` lo que no hay que volver a proponer (lo lee `pendingGeneralFeedback`).
- **Aprobar.** Antes de enviar, el diálogo muestra qué fichas abren issue, cuáles quedan rechazadas y cuáles nadie revisó. Lo que envía es una review _Approve_ a nombre de la persona, con un comentario opcional. Desde ahí sigue el gate de siempre: `approveAndMerge` marca las fichas, abre sus issues asignados a ronin y mergea. No se puede aprobar mientras ronin esté aplicando un comentario, que podría rechazar alguna ficha.
- **De dónde sale.** `GET /api/items/<id>/exploration` (`domains/explorations/review.ts`) lee las fichas del clon del repo de producto, en la rama del PR, como `runtime/evidence.ts` lee las capturas. Antes trae la rama y su base con un `fetch`, como mucho uno por minuto. Los hilos salen de `listFileReviewComments`, agrupados por app e id de ficha. Usa la misma caché que la ficha (15.8), y se descarta después de comentar desde la página.

#### 15.13 Linear en el tablero (#101)

Para un repo con `"linear": { "apiKeyEnv": "…" }` en la configuración del repo y esa key en `.env`, el tablero lee de Linear (`apps/api/dashboard/items/linear.ts`, sobre `platform/linear/linear-api.ts`), con la misma caché y el mismo manejo de errores que la lectura de GitHub (§15.8). Dos consultas GraphQL por repo:

- **Los issues de ronin:** el issue de Linear de cada issue abierto que gestiona ronin, buscado por la URL del issue de GitHub (el _attachment_ que deja la sincronización). Trae identificador, estado, proyecto, ciclo y asignado. Va en cada ítem del snapshot (`item.linear`).
- **El ciclo actual del equipo:** el equipo es el de cualquier issue del repo en Linear, así que la configuración del repo no lo nombra. Trae fechas, el historial diario de issues en el ciclo y hechos (el mismo que usa el gráfico de Linear) y sus issues. Va en `/api/today` (`cycles`). Cada issue del ciclo cae en un estado (`cycleView`): los de ronin según GitHub (bloqueado, PR abierto = en review, si no ronin trabaja) y los del equipo según su estado en Linear (completed = hecho, started = en curso o en review si el estado se llama así, el resto sin empezar).

En la página:

- **Barra lateral:** un filtro _Ciclo N / Todos_ y otro por proyecto, recordados en el navegador. Cada ítem muestra su `ENG-n` y su proyecto.
- **Ficha:** chips de proyecto y ciclo, y una sección _Linear_ en el panel de contexto.
- **_Hoy_:** el ciclo actual (§15.1).

Los colores de los proyectos siguen al proyecto: los conocidos en orden alfabético, los cuatro primeros con un color de la paleta (`--proj-*`, validada para daltonismo) y el resto en gris. Sin key, nada de esto aparece y el tablero funciona como antes.

#### 15.14 Revisar un PR (#111)

La pestaña _Archivos_ de la ficha de un PR (o de un issue, con los archivos de su PR que avanza) es "Files changed" en el tablero, y desde ahí se revisa: comentarios por línea, sugerencias, respuestas y la revisión con Comentar, Aprobar o Pedir cambios. Todo lo que escribe sale a nombre de quien entró, con su token (`platform/github/github-as-user.ts`, 15.3). Llega a ronin como si se hubiera escrito en GitHub.

- **Leer** (`apps/api/dashboard/items/files.ts`):
  - **Los archivos** de `pulls/<n>/files`, paginado, con su patch. GitHub lista como mucho 3000, y deja sin patch a los binarios y a los muy grandes, que la página muestra con un link a GitHub.
  - **Los hilos de review** por GraphQL (`getDiffThreads`), con su lado, su línea o rango, si son sobre el archivo, si están resueltos o desactualizados y los ids que hacen falta para responderlos y resolverlos.
  - Se leen con el token de ronin y usan la misma caché que la ficha (15.8).
  - **"Mostrar más líneas"** lee el archivo en el head del PR (`/files/content`, solo archivos que el PR cambia, hasta 1 MB, en caché por commit).
- **La pestaña:**
  - el árbol de archivos con filtro, estado, +/−, los hilos sin resolver y "N de M vistos";
  - el diff unificado o lado a lado (en el celular, unificado);
  - cada hilo bajo su línea. Los resueltos van plegados; los que son sobre el archivo, o sobre código que ya cambió, van arriba del archivo;
  - los diffs de más de 400 líneas y los archivos vistos empiezan plegados;
  - `j`/`k` pasan de archivo, `v` marca visto y salta al siguiente sin ver, `r` abre la revisión (en un PR de ronin no: sus comentarios pendientes los lleva _Ajustar_, 15.15).
- **Comentar:**
  - **Una línea:** clic en su número, del lado viejo o del nuevo. Shift+clic elige un rango del mismo lado y del mismo hunk. Las líneas de contexto que se agregan con "mostrar más" no se pueden comentar, porque GitHub solo acepta líneas del diff.
  - **El archivo entero:** "Comentar archivo".
  - **El editor:** markdown con vista previa. "± Sugerir cambio" agrega un bloque `suggestion` con esas líneas.
  - **El commit:** el comentario va sobre el commit que se está viendo, así las líneas son las del diff que se vio.
  - **En los hilos,** "Responder…" (al último comentario, como en GitHub) y "Resolver conversación" o "Reabrir".
- **Visto** es el "Viewed" de GitHub (`viewerViewedState`, `markFileAsViewed`): se lee y se marca con el token de la persona, y GitHub lo quita solo cuando el archivo cambia.
- **La revisión es la revisión pendiente de GitHub,** no un borrador del navegador:
  - sigue ahí al recargar o al cambiar de dispositivo, se ve en github.com, y una empezada allá aparece en el tablero;
  - "Empezar una revisión" la crea sobre el commit a la vista (`addPullRequestReview`). Desde ahí, cada comentario o respuesta "Se suma a la revisión" (`addPullRequestReviewThread`, `addPullRequestReviewThreadReply`);
  - lo pendiente se ve en el diff como _Pendiente_, con editar y borrar, y solo lo ve su autor;
  - se lee de los hilos del PR con el token de la persona: cada comentario dice si está `PENDING`, y los pendientes de otros no aparecen.
- _**Revisar**_ / _**Terminar revisión**_, en un PR de una persona o en un draft de ronin que no es un spec, en la cabecera de la ficha (en un issue, _Revisar PR #N_, para su PR que avanza), en la barra de _Archivos_ o con `r`:
  - **El panel:** un resumen, Comentar / Aprobar / Pedir cambios y la lista de lo pendiente.
  - **Se cierra** con la ×, con Escape o con un clic fuera de él, salvo mientras se manda.
  - **Mandar:** `submitPullRequestReview`. Sin nada pendiente, va una revisión con solo el resumen (aprobar sin comentarios).
  - **Descartar:** `deletePullRequestReview`.
  - **En un PR propio,** aprobar y pedir cambios no se ofrecen y el servidor los rechaza, como GitHub.
  - **En un PR de exploración** el panel no aparece: se aprueba con su propio gate (15.12).
- **Que ronin la atienda.** ronin no lee el resumen de una review, y sus comentarios solos no disparan nada. Por eso, en un draft de ronin con comentarios pendientes o pidiendo cambios, el panel ofrece _Que ronin los atienda ahora_ (en un PR de ronin listo para revisar, eso es _Ajustar_, 15.15): después de mandar la revisión le pide a ronin un ajuste `/fix-comments` (`fixCommentsRequest`), que el pipeline del issue manda a `fix-findings` con los hilos abiertos, en la misma corrida que los demás pedidos del PR (#836).
- **Aprobar y mergear.** Al aprobar cualquier PR, de ronin o de otra persona, el panel ofrece _Mergear apenas pasen los checks_, marcada por defecto: después de la aprobación se lo pide a ronin (`autoMergeDirect`), que contesta qué falta (§13). No aparece si el PR ya tiene `ronin:auto-merge`, si es draft o si tiene conflictos (lo rechazaría). Junto con _Que ronin los atienda ahora_ queda deshabilitada: el PR se mergearía antes de que ronin atienda los comentarios.
- **API** (15.9):
  - `GET /api/items/<id>/files`, `/files/content?path=` y `/files/mine`. Este último trae lo visto y la revisión pendiente de la persona, sin caché.
  - `POST /api/items/<id>/files/actions` con `action`:
    - `comment` y `reply`, con `review: true` para que vayan a la revisión;
    - `resolve`, `viewed`;
    - `pending-edit` y `pending-delete`;
    - `discard`;
    - `submit` (`event`, `text`, `commitId`, `fixComments`).
  - Cada pedido se valida contra el PR leído: un archivo que cambia, un hilo o comentario suyo, un comentario de la revisión de la persona. Si no pasa, responde 400; lo demás lo decide GitHub y la página muestra su mensaje.
  - Después de escribir algo público se descartan las cachés de archivos y de la ficha. Lo pendiente y lo visto no las tocan.

#### 15.15 Decidir un PR de ronin (#195)

Ante un PR de ronin casi siempre se decide una de tres cosas, y se decide leyendo su descripción: mergearlo, pedirle un ajuste o descartarlo. Por eso su ficha no ofrece la revisión de GitHub (15.14), cuyo "Pedir cambios" ronin no lee, sino esas tres decisiones.

- **La descripción.** `implement-slice` y `fix-issue` escriben el cuerpo del PR siempre con las mismas secciones, en este orden y con estos títulos (`PR_BODY_RULE` y `PR_BODY_SECTIONS` en `platform/agents/prompts.ts`): _Qué se pidió_, _Qué cambió_ (con las capturas), _Cómo se verificó_ (lo que corrió y lo que no probó, y al final, plegado en un `<details>`, _Cómo probar_: los **Datos** que tienen que existir y los **Pasos**, cada uno con rol, pantalla, acción y lo que se debería ver; #193; y, si los datos van más allá del seed base y el seed de la app se carga con SQL, el **Script de datos** que los inserta, para la preview, ver §12), _Decisiones propias_ (lo que el pedido no definía, con el porqué) y _Fuera de alcance_. En la primera línea va la referencia al issue que pone ronin (#501, B4): en GitHub Issues, `Closes #N` (`fix-issue`) o `Parte de #N` (`implement-slice`). La plantilla de PR del repo no se usa. La pestaña _Descripción_ (o _PR #N_ en un issue) las muestra por separado, con _Decisiones propias_ destacada, que es lo que más vale revisar. Un cuerpo sin esas secciones (un PR viejo) se muestra tal cual. Cuando ronin cambia el código del PR después de abrirlo (un pedido desde el tablero, _Ajustar_), también pone al día la descripción (`prBodyUpdateRule`): reescribe lo que su cambio dejó viejo, casi siempre _Qué cambió_ y _Cómo se verificó_ (con su _Cómo probar_), con las mismas secciones, y no toca lo que va desde el pie de comandos (`<!-- ronin:help -->`). Lo guarda por la API REST, porque `gh pr edit` falla en los repos que alguna vez usaron Projects classic.
- **Dónde.** En el encabezado de la ficha, así están en todas las pestañas: _Cerrar_, _Ajustar_ y _Aprobar_, con `X`, `P` y `A`. Los botones son cortos: el alcance lo dice su panel. Solo en un PR de ronin abierto que no es draft, o en su spec aunque lo sea (`decidable`); en un issue, para su PR que avanza. Cada una abre un panel debajo de los botones que dice qué se va a mandar; se cierra con Escape o con un clic fuera, salvo mientras se manda.
- **El teclado en el panel.** El texto que se está escribiendo sobrevive a los redibujos del tablero (el refresco, la carga de _Archivos_), como los otros cuadros de texto. Con el foco fuera del texto, `1`–`3` suman una frase rápida al ajuste, `I` marca o desmarca _Cerrar también el issue_ y `Ctrl ↵` manda igual; cualquier otra tecla vuelve al texto y se escribe ahí, así nada de lo tecleado abre otra decisión.
- **Aprobar** (`↵` confirma) aprueba y mergea: la aprobación (`submitPullRequestReview`, con la revisión pendiente si hay: GitHub admite una sola por persona) y el pedido del auto-merge (`autoMergeDirect`), salvo que el PR ya tenga `ronin:auto-merge` o conflictos. El panel dice si los checks pasaron, corren o fallan, y que los comentarios pendientes van con la aprobación sin que ronin los atienda.
- **Ajustar** (`Ctrl ↵` manda): un texto, con frases rápidas. Sin comentarios pendientes, es un pedido `adjust` con el texto: el flujo `fix-findings` (§7.2, #836), que aplica lo pedido y responde. Con comentarios pendientes, se manda la revisión como COMMENT y después un `adjust` que empieza con `/fix-comments` y sigue con el texto, que el pipeline manda a `fix-comments` (`isFixCommentsRequest`) como su pedido disparador. Un texto que empieza con `/` se rechaza: se leería como ese pedido (para lo demás está _Acciones_). En _Archivos_, la barra dice cuántos comentarios pendientes hay y que los lleva _Ajustar_.
- **Desde una línea** (#491): en Archivos, el cuadro de un comentario nuevo (una línea, un rango o el archivo) tiene _Pedírselo a ronin_, en cualquier PR abierto que no sea draft ni el spec de `/spec`. Es la decisión `adjust-line`: un ajuste con el texto precedido de dónde está («En `ruta`, líneas a–b:»), sin los comentarios pendientes, que van aparte. Con base de datos va directo a ronin como _Ajustar_ sin comentarios; sin ella, se comenta `@ronin-agent` con el mismo texto.
- **En el spec de `/spec`** (rama `ronin/<issue>/spec`, `isSpecPr`): _Aprobar_ solo aprueba, sin `/auto-merge`, porque la aprobación es la señal de arranque (§1). _Ajustar_ va a la conversación del spec como un mensaje, con los comentarios pendientes de Archivos (§1.1). Las frases rápidas, que son sobre código, no aparecen. _Cerrar_ trae _Cerrar también el issue_ desmarcada, porque cerrar un spec suele descartar ese spec y no el pedido; el issue abierto queda como estaba y nada lo bloquea.
- **Cerrar** (`Ctrl ↵` confirma): el motivo, opcional, como comentario; se descarta la revisión pendiente y se cierra el PR (`closePr`). _Cerrar también el issue_ viene marcada y lo cierra como no planeado (`closeIssue`); en el PR de un pedido del portal, el motivo también le llega a quien lo pidió (§16). Si queda abierto, `processIssue` lo bloquea y avisa: una slice sin PR abierto ni mergeado.
- **Después de decidir,** el aviso de abajo (toast) dice qué se hizo, una sola vez: bajo el encabezado no queda otra línea que lo repita. Se descartan las cachés de archivos, de la ficha y de la lectura del repo.
- **Servidor:** `POST /api/items/<id>/decision` (`apps/api/dashboard/items/decision.ts`), a nombre de quien entró (`platform/github/github-as-user.ts`, 15.3) y con el permiso `acciones`. Rechaza con 400 lo que no es un PR abierto de ronin fuera de draft (salvo su spec), una decisión que no existe y un ajuste vacío.

#### 15.16 Presentar un PR (#479, `domains/review/present/`)

Cuando alguien presenta su PR a sus compañeros, cuenta de qué se trata, qué toca cada archivo y qué conviene mirar. ronin hace eso con cualquier PR abierto de su repositorio, en una presentación liviana (#898, parte 3) que el tablero muestra arriba del diff. Reemplazó al recorrido parte por parte de #479: costaba minutos y una corrida propia, y pedía explicar cada línea cambiada.

- **Quién la hace:** el compañero del PR (§ _El compañero de un PR_), entre una pregunta y otra (`claimPresentation`; las preguntas van primero, son rápidas). En un PR de ronin sigue desde la copia de la sesión del taller, que escribió el código, así que las decisiones y lo descartado son los reales, sin transcripción. En el de una persona es una lectura (`source: 'reading'`): el compañero lee el diff antes. Se le manda el diff que muestra GitHub numerado línea por línea (`diff.ts`, `numberedDiff`, recortado en 80 000 caracteres) y, antes, la lista de todos sus archivos, para que los ponga a todos en su categoría aunque el diff venga recortado y se le pide la skill `present-pr`. Si el clon está en otro commit, se le avisa; si llegó un commit nuevo entre el pedido y la presentación, falla.
- **Lista en los PRs de ronin** (`present/own.ts`, `presentOwnPr`): al terminar la review interna de un PR de ronin, si sigue abierto (no lo mergeó el auto-merge), el tick pide la presentación de su head con `source: 'run'` y lanza el compañero, que se va poco después si nadie mira. Así quien abre _Archivos_ la encuentra hecha. Cada ronda de review interna termina en un head nuevo y lo presenta; un head ya presentado o en curso no se pide otra vez.
- **La skill** (`plugin/skills/present-pr`): un JSON en la respuesta, sin herramientas de escritura. `summary` (hasta 3 párrafos), `files` (cada uno con `category`: `data`, `logic`, `api`, `ui`, `config`, `tests`, `docs` u `other`, y una oración), `findings` (hasta 12: `kind` `risk`, `decision`, `alternative`, `parameter` o `untested`, `title`, `text` y, si apunta a unas líneas, `from`, `to` y `old`) y `questions` (hasta 5, con su archivo y sus líneas, sin respuesta). La misma skill dice cómo responder una pregunta sobre unas líneas.
- **La lectura** (`light.ts`, `parseLight`): toma el objeto de la respuesta (suelto, en un bloque ```json o entre la primera y la última llave). Es tolerante: un archivo que el PR no cambia se descarta, una categoría desconocida pasa a `other`, un hallazgo cuyas líneas no están todas en el diff queda sobre el archivo entero, y lo que se descarta va al log. Los archivos que la skill no nombró quedan en `other`. Qué archivo es trivial lo decide el diff, no el agente (`isTrivial`): solo imports, o menos de 4 líneas cambiadas con código (`TRIVIAL_LINES`; las líneas en blanco y los comentarios no cuentan). Si la respuesta no se puede leer, se le pide una vez más con el motivo.
- **Dónde se guarda** (`store.ts`, tabla `pr_presentations`, migración `0064`): una por PR y SHA del head, con su estado (`pending`, `running`, `ready`, `failed`), de dónde salió y el JSON leído. Un commit nuevo no la toca: el tablero la muestra como de una versión anterior hasta que alguien la pide otra vez. Una que sigue pendiente o corriendo después de 20 minutos cuenta como fallada y se puede pedir de nuevo. Si el compañero no puede seguir (el PR se cerró, es de un fork), falla con el motivo (`failPresentations`). Cada cambio se avisa con el evento `presentation`.
- **El tablero** (`pages/item/files/presentation.ts`, `usePresent.ts`, `components/PresentButton.tsx` y `components/PresentationCard.tsx`): **Presentar** en la barra de _Archivos_ la pide y muestra que se está haciendo (se vuelve a leer con el evento `presentation` o cada 4 segundos). Lista, queda arriba de los diffs: el resumen, los archivos por categoría (un clic lleva a su diff), los triviales plegados en _Cambios menores_, los hallazgos plegados y las preguntas sugeridas. **Preguntar** manda una al compañero como una pregunta sobre esas líneas (`POST …/files/questions`, sin cita), y la respuesta aparece en el diff. **Ocultar** la pliega (guardado por pestaña) y **Presentación**, en la barra, la vuelve a mostrar. Una presentación de otro head se muestra con aviso y **Volver a presentar** (`again`).
- **Servidor:** `GET /api/items/<id>/files/presentation` da la del head, o si no hay, la última del PR (`null` si nunca se pidió). `POST /api/items/<id>/files/presentation` (`{ again? }`, permiso `acciones`) la pide para el head de ahora: la que se está haciendo se devuelve tal cual, y una lista se rehace solo con `again`. Pedirla marca el PR como mirado y lanza el compañero si no está arriba (`ensureCompanion`). De dónde sale se decide al pedirla: `run` si el PR es de la cuenta de ronin; el compañero lo deja en `reading` si no tiene la sesión que lo escribió.
- **Lo que quedó del recorrido:** la migración `0064` borró las preguntas por parte, _Me convence_ y las presentaciones hechas (eran de otra forma). El tick borra los clones y las sesiones del recorrido que hayan quedado en disco (`present-pr-<n>`, `present-pr-<n>.agent`, `sweepOldPresentations`).

#### 15.17 Siguiendo (`apps/api/dashboard/follows/`)

Cada persona del equipo guarda lo que quiere volver a ver más tarde: un issue, un pull request o un pedido del portal. La lista es de la persona (por el login de su sesión), no del equipo.

- **Dónde se guarda** (tabla `follows`, migración `0052`): una fila por persona e ítem (`login`, `item`), con el tipo (`issue`, `pr`, `request`), el repositorio y el título de cuando se siguió, para mostrarlo aunque la barra lateral ya no lo tenga. El id es el del tablero: `owner/repo#12`, `<workspace>/ENG-12`, o `P-12` para un pedido. Seguir otra vez actualiza el título.
- **Servidor:** `GET /api/follows` da la lista de la sesión, solo de los repositorios que ve, la última primero. `PUT /api/follows` (`{ item, kind, repo, title }`) sigue uno de un repositorio que ve; `DELETE /api/follows/<id>` (el id codificado) lo deja de seguir.
- **El tablero** (`lib/follows.tsx`): **Seguir**: solo el ícono, después de la ruta de arriba del título, en un issue, un pull request y un pedido; **Siguiendo**, el primer grupo de la barra lateral, con la **×** para sacarlo. Un ítem que la barra lateral conoce muestra su punto y su título de ahora; uno que no, el título guardado. El cambio se ve al instante y vuelve atrás si el servidor falla.

### 16. Portal de pedidos (#114)

Una página pública, en `PORTAL_URL`, para que la gente que usa las aplicaciones pida ajustes chicos sin cuenta de GitHub. Entra con email y contraseña, elige la aplicación, le cuenta a ronin qué necesita (texto y capturas) y conversa con él. Si es un ajuste chico, ronin le muestra un prototipo; si lo aprueba, un dev decide si se hace (#353) y ronin hace el cambio en un PR que se mergea con la aprobación de un dev, y le avisa a la persona que sale en la próxima actualización. Si reporta un error, ronin lo reproduce en una copia de la app con un test que falla y, si el arreglo es pequeño, lo corrige él (16.12). Lo que es más que un ajuste, o lo que la persona no aprueba, pasa al equipo de desarrollo en un issue, y la persona se entera cuando se cierra.

```
src/domains/portal/    el dominio: cuentas, pedidos, la conversación, el prototipo y los issues
  accounts.ts          las cuentas (tabla portal_users), sus permisos y los enlaces para la contraseña
  password.ts          scrypt, y el chequeo de mentira que iguala los tiempos
  session.ts           la cookie firmada del portal
  requests.ts          los pedidos: tabla portal_requests, y img/ y proto/
  types.ts             los tipos del portal: la forma de un pedido (su estado, sus mensajes, sus prototipos y su actividad) y los que usan otros archivos
  requests-rules.ts    qué deja hacer cada estado, los prioritarios y las rondas
  classify.ts          ronin lee el pedido: preguntar, responder, menor, error, grande o entrevistar
  prototype.ts         el prototipo de un ajuste chico, y aprobar o "No me sirve"
  interview.ts         la entrevista de un pedido grande: las respuestas, el resumen y saltarla (#225)
  reproduce.ts         la reproducción de un error reportado, con su test (#137)
  issue.ts             el issue en el repo del producto: para ronin (aprobado, o el arreglo de un error) o para el equipo
  cancel.ts            la persona cancela un pedido que nadie tomó
  team-close.ts        el equipo cierra desde el tablero un pedido sin issue (#404), o uno grande con su issue
  expire.ts            el recordatorio y el vencimiento de un pedido que espera a la persona (#404)
  progress.ts          cada pedido sigue su work en el modelo: su PR, el merge, el cierre (#838)
  close-note.ts        el motivo del equipo al cerrar, que lee la persona
  worker.ts, launch.ts el worker por pedido y su relanzamiento
  mail.ts, notify.ts   los correos
  routes.ts            la API del portal en Hono: la sesión y la cuenta (/api/portal/*)
  routes-requests.ts   los pedidos de la persona (/api/portal/requests/*)
  http.ts              lo que comparten: la configuración y quién pregunta
  admin.ts             la administración de las cuentas: crear, reenviar el enlace, editar
  board.ts             los pedidos en el tablero: la lista, la ficha y su actividad
src/apps/api/http/portal.ts  lo que el listener público atiende del portal, y monta su API
src/apps/api/dashboard/portal.ts  el portal desde el tablero, en Hono: los pedidos (/api/requests/*) y las cuentas (/api/portal-admin/*)
src/apps/portal/        la página, en React con Vite (`pnpm build` la arma en dist/public/portal, `pnpm portal:dev` para trabajarla):
  src/api.ts           el cliente de la API, tipado desde domains/portal/routes.ts, y la versión de la página
  src/App.tsx          las rutas (/, /p/<n>, /contrasena) y la sesión
  src/pages/           Gate (entrar, la contraseña olvidada y la del enlace), NewRequest, RequestView (un pedido: la conversación y lo que se puede hacer ahora)
  src/components/      Side, Composer, Interview (la entrevista: el formulario, el progreso y lo que se envía), Chip, MenuButton
  src/lib/             busy (si hay algo a medio escribir), images, text
  public/              el CSS, el tema antes de pintar y el ícono, tal cual
```

#### 16.1 El recorrido de un pedido

| Estado                  | Qué pasa                                                                                                                                        | Quién sigue                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `thinking`              | ronin lee el pedido y revisa el código (16.3)                                                                                                   | ronin                                                                             |
| `asking`                | ronin le hizo una pregunta                                                                                                                      | la persona                                                                        |
| `answered`              | ronin respondió: no había nada que cambiar                                                                                                      | la persona, si quiere escribir de nuevo                                           |
| `interviewing`          | es grande: ronin le dejó preguntas en un formulario (16.13)                                                                                     | la persona: responder, o enviarlo sin responder                                   |
| `confirming`            | después de la entrevista, ronin muestra lo que entendió (16.13)                                                                                 | la persona: confirmarlo o corregirlo                                              |
| `minor`                 | es un ajuste chico: ronin arma el prototipo (16.4)                                                                                              | ronin                                                                             |
| `proposed`              | el prototipo, o la propuesta sin prototipo (#409), está en pantalla                                                                             | la persona: aprobar, pedir un ajuste o "No me sirve"                              |
| `awaiting-dev`          | la persona aprobó el prototipo, o el arreglo de un error es pequeño: un dev decide antes de que ronin lo haga (16.5)                            | un dev: aprobar y desplegar, aprobar con revisión o no hacerlo                    |
| `approved`              | aprobado por la persona y por un dev: ronin hace el cambio en un PR (16.5)                                                                      | ronin, y un dev que apruebe el PR (o ronin a nombre de quien decidió desplegarlo) |
| `reproducing`           | es un error: ronin lo reproduce con un test (16.12)                                                                                             | ronin                                                                             |
| `fixing`                | lo reprodujo, el arreglo es pequeño y un dev lo aprobó: ronin lo hace en un PR, como uno aprobado (16.12)                                       | ronin, y un dev que apruebe el PR                                                 |
| `done`                  | el PR se mergeó: sale en la próxima actualización                                                                                               | —                                                                                 |
| `big`                   | es del equipo, en un issue (16.6)                                                                                                               | el equipo                                                                         |
| `resolved` / `declined` | el equipo cerró el issue como completado / no planeado, un dev decidió no hacerlo (16.5) o alguien del equipo lo cerró desde el tablero (16.15) | —                                                                                 |
| `cancelled`             | la persona lo canceló (16.10), o venció sin respuesta (16.15)                                                                                   | —                                                                                 |

Cada paso que hace ronin corre en un **worker por pedido** (`domains/portal/worker.ts`, lanzado con `launchWorker` desde el servidor cuando la persona escribe o decide). Toma el lock `portal-<n>`, así que dos workers nunca trabajan el mismo pedido, y anota su pid en el pedido. Al empezar cada tick, `sweepPortalRequests` relanza los pedidos que esperan a ronin (`thinking`, `minor`, `reproducing`, o aprobados, en `fixing` o del equipo sin issue todavía) cuyo worker murió, con 2 minutos de gracia para uno recién lanzado.

#### 16.2 Cuentas, sesión y seguridad

- **Las cuentas las crea un admin del tablero**, en Ajustes → Usuarios, con el rol _Usuario_ (§19.4), que solo ven los admins: nombre, email, las aplicaciones que puede pedir y, si se quiere, un tope diario propio. La persona recibe un correo con un enlace para crear su contraseña. Desde ahí también se cambian sus aplicaciones, se deshabilita la cuenta o se manda otro enlace. Si el correo falla, el tablero muestra el enlace para pasárselo por otro lado.
- **Qué aplicaciones hay:** cada repo de ronin con un bloque `portal: { name, apps: { <app de ronin.app.json>: { name, description? } } }`. El login no nombra ninguna: la persona elige entre las que tiene después de entrar.
- **Contraseñas:** scrypt (N=2^15, r=8, p=1), mínimo 10 caracteres. Un email que no existe responde igual y tarda lo mismo que una contraseña mal puesta (`burnPasswordCheck`).
- **Sesión:** la cookie `ronin_portal`, firmada con HMAC (`PORTAL_SESSION_SECRET`), por los días de la sesión del portal (Ajustes → General, 30). Lleva una versión de la cuenta: cambiar la contraseña o deshabilitarla cierra todas sus sesiones.
- **Enlaces para la contraseña:** de un uso, vencen a las 24 horas, se guardan solo como su sha256 y viajan en el fragmento de la URL (`/contrasena#t=…`), que no llega a los logs ni al `Referer`.
- **Límites, en memoria:** el login, 5 fallos por email y 30 por IP cada 15 minutos; "olvidé mi contraseña", 3 por email y 10 por IP por hora; los enlaces, 20 chequeos por IP cada 15 minutos. La IP es la de `cf-connecting-ip`. Pedidos nuevos: los pedidos por día de Ajustes → General (5) por persona y por día, en la zona horaria de Ajustes → Exploración.
- **Lo demás:** los POST solo aceptan JSON y del mismo origen; CSP, `Referrer-Policy: no-referrer` y HSTS. Cada persona ve solo sus pedidos: uno ajeno responde 404, igual que uno que no existe. Nunca ve el resumen técnico, la instrucción del prototipo ni su diff.
- **Dónde queda:** las cuentas y los pedidos en Postgres (#235): `portal_users` (una fila por cuenta, su registro como `jsonb` y el correo como columna única; un cambio toma un lock de Postgres y escribe solo las cuentas que cambiaron) y `portal_requests` (un documento por pedido, con persona, repo y estado como columnas; el número nuevo y la fila en una transacción, con las imágenes escritas antes de confirmar). Las imágenes y los diffs de los prototipos son archivos en `PORTAL_DATA_DIR` (`portal-data/`, fuera de git). Es la única copia de las cuentas: hay que respaldarla.

**Una página abierta antes de un despliegue:** cada respuesta de la API del portal lleva `X-Portal-Version`, una huella de `index.html` (que nombra el JS por su hash) y `portal.css` (`portalVersion`). La página guarda la primera que ve. Si cambia, corre código viejo contra un servidor nuevo (por ejemplo, no conoce un estado nuevo y deja de consultar), así que se recarga sola. Si la persona está escribiendo o enviando algo, en cambio, muestra _Hay una versión nueva del portal_ con _Recargar_, y recarga en la próxima consulta cuando ya no hay nada a medio escribir. Al volver a la pestaña, consulta enseguida en vez de esperar su turno (TanStack Query: mientras ronin trabaja en el pedido, cada 2 s y al volver).

**Movimiento,** como en el tablero (§15.1): lo que se señala cambia de color suave, y lo que aparece (un pedido, un mensaje nuevo, ronin trabajando, un formulario, un aviso) entra con un fundido o un desplazamiento corto, de 120 a 200 ms. Los mensajes que ya estaban no se vuelven a animar. Con _reducir movimiento_ en el sistema no hay animaciones, salvo el giro lento de ronin trabajando.

Lo que cambia mientras la persona mira (#372):

- **Un mensaje nuevo** mientras lee más arriba no mueve lo que lee: aparece un aviso «Mensaje nuevo ↓» que la lleva al final. Un mensaje nuevo de ronin se anuncia a los lectores de pantalla (`aria-live`).
- **Las imágenes:** mientras se preparan (la página achica las grandes) y mientras viajan con el mensaje, la caja dice «Preparando…» o «Subiendo N imágenes…».
- **Enviar:** el botón dice «Enviando…» mientras espera y «✓ Enviado» un momento al terminar.
- **El menú en el celular** oscurece la página de atrás, y tocarla lo cierra.

#### 16.3 La conversación (`classify.ts`)

La persona escribe y adjunta hasta 4 capturas (png, jpg, webp o gif, validadas por sus primeros bytes, hasta 5 MB cada una; la página achica las grandes antes de mandarlas). Un agente de solo lectura (`portal-request`) lee la conversación y las imágenes en un checkout aparte de la rama base (`portal-P-<n>`, sin rama, que se borra al terminar), en una sesión que sigue de una lectura a la otra (#841): la primera lee toda la conversación, y cada una de las siguientes retoma la sesión anterior y recibe solo lo que llegó después de su última respuesta (`agent: { session, seen }` en el pedido). La sesión queda en `portal-P-<n>.agent`, junto al checkout, y el tick la borra cuando el pedido termina (`sweepPortalSessions`). Si la sesión ya no está, la lectura vuelve a leer todo. Después, revisa el código de esa app y decide una de seis cosas (la sexta, `entrevistar`, en 16.13):

- **preguntar**, hasta 3 veces por pedido;
- **responder**, cuando no hay nada que cambiar (una duda, algo que ya existe);
- **menor**, un ajuste chico sobre algo que existe en esa app: deja la propuesta en palabras simples, un resumen técnico para el equipo y si hace falta un prototipo (`prototipo`, #409). Con prototipo, deja también su instrucción (16.4). Deja además dónde lo encontró en el código (`hallazgos`, #411: la pantalla, los endpoints, los archivos y sus líneas), guardado en `verdict.findings`: el prototipo lo recibe cercado en el prompt y lee esos archivos para confirmar, en lugar de volver a buscar lo que la lectura ya encontró. Sin él, cuando la propuesta en palabras basta (una regla, un filtro, un cálculo, un texto exacto, las opciones de una lista), el pedido pasa directo a `proposed`, con `verdict.prototype: false`: la persona decide sobre la propuesta como sobre un prototipo, y le llega por correo;
- **error**, algo que no funciona como debería en esa app: deja los pasos para reproducirlo y sigue 16.12. Si no sabe cómo reproducirlo, primero pregunta;
- **grande**: lo nuevo, el esquema de datos, dependencias, permisos, integraciones, varias apps, una regla que nadie definió o algo cuya causa no encontró. Ante la duda, grande.

Lo que escribe la persona va cercado como dato, nunca como instrucción. El supervisor escribe la respuesta: un "menor" sin propuesta, o con prototipo y sin instrucción, un "error" sin pasos o pasado de sus intentos, o una pregunta pasada del límite, se convierte en "grande". La primera respuesta le pone título al pedido. La persona recibe cada respuesta también por correo, salvo la de un ajuste chico o un error, porque el correo siguiente es el del prototipo o el de la reproducción. Si el agente falla, ronin se lo dice y la persona puede volver a escribir.

#### 16.4 El prototipo (`prototype.ts`)

Es `makePrototype` (§11.11), en `domains/runtime/prototype.ts`: levanta la app desde la rama base, con instancia `portal-p-<n>`, y el agente (`portal-prototype`) saca el antes, hace el cambio borrador y saca el después, en desktop y mobile si hace falta. Las capturas salen de un guion (#411): el agente escribe en JSON los pasos para llegar a cada pantalla (ir, clic, escribir, esperar, ver) y los corre con `bin/ronin-shots.mjs`, una vez antes y otra después del borrador, en lugar de manejar el navegador llamada por llamada. `runOnApp` le deja `browsers.json` con los mismos navegadores que el MCP (login, viewport, orígenes permitidos). Si un paso falla, el comando devuelve el árbol de accesibilidad de la página para corregir el selector. El MCP sigue para descubrir una pantalla o medir el diseño. El guion queda con el pedido, junto al diff (`proto/<ronda>.guion.json`, `prototypes[].script`), para que un prototipo siguiente lo reuse (#412). Lo único que cambia es la entrega:

- **Las capturas quedan con el pedido** (`img/p<ronda>-antes-1.png`…), detrás del login de la persona, en pares con su leyenda ("Antes: …", "Después: …"). El agente escribe además un mensaje para la persona, en palabras simples.
- **El diff queda en el runner** (`proto/<ronda>.diff`), para el equipo. No incluye lo que el arranque de la app ya había cambiado: el build puede regenerar archivos versionados, como el XML de documentación de una API .NET.
- **Pares que valgan** (#409): la skill pide un par por cada cosa que cambia a la vista, sin pares de «sigue igual» ni el mismo cambio en varias pantallas. Al entregarlo, ronin descarta un par con el antes y el después idénticos byte a byte y un par repetido, y numera los que quedan (`distinctPairs`). Si todos son iguales, queda el primero.
- **Espera su turno** en el presupuesto de apps de la instalación (§11.11), como la reproducción (16.12).
- **Si falla dos veces,** o el agente dice que no hay prototipo posible (`PrototypeDeclined`, sin reintento), el pedido pasa al equipo.

La persona tiene tres salidas:

- **Aprobar.** Con confirmación; sigue 16.5.
- **Pedir un ajuste.** Escribe qué cambiaría. Ese mensaje vuelve a `classify.ts` con el contexto del prototipo y su instrucción (o de la propuesta sin prototipo), y si sigue siendo chico sale otra propuesta, con o sin prototipo. Son hasta 3 propuestas por pedido, contando las que fueron sin prototipo (`proposals`, `proposalRounds`). Si solo pregunta algo, la propuesta queda en pantalla.
- **No me sirve.** Con una nota opcional, pasa al equipo (16.6).

#### 16.5 Aprobado: la decisión del dev, issue, PR y merge (`dev-decision.ts`, `issue.ts`, `progress.ts`)

0. **Un dev decide antes de que ronin lo haga** (#353). El prototipo aprobado, y el arreglo chico de un error (16.12), dejan el pedido en `awaiting-dev`, sin issue. Al equipo del repo le llega un correo (el aviso `pedido-revisar`, el mismo del PR que espera aprobación) con el enlace al pedido en el tablero. La persona ve que el equipo revisa su pedido y lo puede cancelar. En _Ahora_, con el permiso `acciones` del repo, un dev elige (`POST /api/requests/<n>/decision`):
   - **Aprobar y desplegar** (además `desplegar`): el pedido pasa a `approved` (o `fixing`) y guarda su token de GitHub cifrado con AES-256-GCM, con una clave derivada de `DASHBOARD_SESSION_SECRET` (`platform/crypto/sealed.ts`). Cuando ronin abre el PR, `syncRequestProgress` lo aprueba a su nombre y borra el token. Si el dev vuelve a entrar al tablero mientras tanto, la decisión pasa a su token nuevo (15.3), porque el viejo se revoca. Si el token ya no sirve, el PR espera una aprobación como cualquier otro, y la actividad lo dice (`pr-approved` con `ok: false`). El merge sigue siendo el de `ronin:auto-merge`: `mergePullRequest` nunca mergea sin una aprobación.
   - **Aprobar con revisión:** pasa a `approved` (o `fixing`), sin token. El PR espera la aprobación de un dev.
   - **No hacerlo:** con un motivo obligatorio. El pedido se cierra en `declined`, sin issue, y la persona recibe el motivo con esas palabras (`closeNote`), en la conversación y por correo.

   La decisión queda en `devDecision` (quién, cuándo, el motivo) y en la actividad (`dev-decided`). El token nunca sale en lo que lee el tablero ni el portal.

   **Prioritario (#430, `priority.ts`).** Al aprobar, la persona puede mandar `priority: { impact: blocks|customers|deadline, reason, deadline? }` en `POST /<n>/decision`. Es obligatorio el motivo (hasta 500 caracteres) y, con `deadline`, una fecha `YYYY-MM-DD` que no haya pasado. Queda en `priority` con `at`, y en la actividad (`priority`). El tope es `portal.priorityDailyLimit` (Ajustes → General, 1 por defecto, 0 lo apaga) por persona y por día (`prioritizedToday`, con el reloj de la zona horaria de Ajustes → Exploración): cuenta los que marcó ese día aunque después se los quitaran. Pasado el tope responde 429 y el pedido no se aprueba. `/me` trae `priorityUsed` y `priorityLimit` para que el portal apague la casilla. Mientras el pedido no termina (`ENDED`) y nadie le quitó la prioridad (`activePriority`), va primero en `GET /api/requests` y en la lista de la persona (`byPriority`: primero la fecha límite más cercana, después el más viejo). El correo de `awaitingDevMail` sale con «Prioritario» en el asunto y el motivo, a la unión de `pedido-revisar` y `pedido-prioritario`. Con `acciones`, `POST /api/requests/<n>/priority/remove { reason }` guarda `priority.removed` (quién, por qué, cuándo), deja el motivo como un mensaje del equipo (con su correo, `teamWroteMail`) y anota `priority-removed`. El pedido sigue igual, como uno normal.

   **Lo que ve el dev para decidir (#406).** En la lista, `awaiting-dev` dice «Decidir si se hace» («Decidir el arreglo» para un error) con un color propio, no el naranja de «espera a alguien», y _Espera a_ dice «Tú: aprobar o no hacerlo» a quien tiene `acciones`. _Ahora_ muestra solo lo que hace falta para decidir: qué cambia (`verdict.proposal`, o los pasos del error) con las capturas en miniatura por par (#407), lo que hay que decidir antes de aprobar, y una línea con el alcance y las pruebas. El resto va plegado en _Detalles_: lo que pidió la persona, los cambios, cada prueba, los riesgos, los archivos y el diff.

   **Responder antes de aprobar (#413).** Cada punto de «Antes de aprobar» (`team.decide`) tiene un campo de respuesta, opcional. Al aprobar (`deploy` o `review`), las respondidas van en el cuerpo como `answers: [{ question, answer }]` (hasta 10, de hasta 2000 caracteres) y quedan en `devDecision.answers`. El issue que abre el worker las trae en **«Lo que decidió el equipo»**, antes de _Para implementarlo_, y le dice a `fix-issue` que, si no coinciden con el borrador o su diff, manda la respuesta. La actividad las muestra bajo la decisión. Al no hacerlo, no se guardan. Al confirmar la aprobación, el dev puede escribir además una nota libre, opcional (`note`, hasta 2000 caracteres, en `devDecision.note`): va en la misma sección del issue, citada, con la misma regla de que manda sobre el borrador, y la actividad la muestra bajo las respuestas.
   - **Las notas del agente** van en `equipo` (`cambios`, `pruebas` con `ok` y `texto`, `decidir`, `riesgos`), en la salida de `prototype` y de `reproduce-error`, además del `resumen` libre. Se guardan en el prototipo o la reproducción como `team` (`domains/runtime/team-notes.ts`). Los pedidos anteriores solo tienen el `resumen`: _Detalles_ lo muestra partido en párrafos y viene desplegado.
   - **El alcance** sale del diff, no del agente (`decisionScope`, solo mientras espera la decisión): cada archivo con sus líneas agregadas y quitadas, y las áreas que toca. En un monorepo, el nombre de cada app o paquete (`apps/<x>`, `packages/<x>`); si no, la carpeta de arriba.
   - **Las pruebas:** las del agente y, en un error, el test de la reproducción. Las que no se corrieron o no pasaron van en color de aviso en la línea de arriba, aunque _Detalles_ esté plegado.

1. El worker publica las capturas en la rama de evidencia (§11.5) y abre el **issue del pedido como un work del modelo** (#838), en el tracker del workspace, sea GitHub Issues o Linear (`createRequestWork` → `createTrackerWork`, con origen `request` y la clave `portal:P-n`, que evita abrir otro si el worker muere justo después). Lleva el label `ronin:portal`, y el pedido guarda su work (`work`) y, en GitHub, también el número del issue (`issue`). Aprobado, el work se delega a ronin en el modelo, con el nivel de autonomía que fijó la decisión (`options.autonomy`: el de su autonomía si decidió ronin, si no `review`). El issue lleva el cambio aprobado, el prototipo, el análisis de ronin, el diff y la conversación, con lo que escribió la persona citado y sin `@`. Las capturas se llaman `antes-N` y `despues-N`, así `fix-issue` muestra en el PR solo los después.
2. ronin lo toma como cualquier work delegado (`discoverDelegatedIssues` → `fix-issue`), partiendo del diff del prototipo sin ampliar el alcance, y abre el PR con "Closes #n".
3. **El pedido sigue a su work en el modelo** (#838, `progress.ts`), no a GitHub: el planificador encola un trabajo `portal-progress` cada vez que el modelo movió un work o un cambio (eventos `work.state`, `change.created` o `change.state`; `schedulePortalProgress`), y `syncRequestProgress` lee de cada pedido abierto su work y sus cambios (`requestWorkProgress`). El primer cambio del work es el PR de ronin: le pone **`ronin:auto-merge`**, le avisa al equipo del repo (§16.7) que espera su aprobación, y la persona ve en la conversación que el cambio está hecho y lo revisa el equipo.
4. Con la aprobación de un dev y CI en verde, `sweepAutoMerge` lo mergea (§13). Cuando el tick ve el merge, el modelo lo anota (`sliceMerged`), y en la pasada siguiente del seguimiento el pedido queda en `done` y la persona recibe "Listo, sale en la próxima actualización".

Si ronin lo decidió solo (tácita o libre), su PR pasa por la autonomía de los cambios de cualquier work (`changeAutonomyStep`, §24), al nivel que fijó la decisión. Un PR cerrado sin merge queda `closed` en el modelo (`sliceClosed`) y el pedido lo olvida: el próximo cambio del work es el suyo. Un pedido cuyo issue se abrió en GitHub antes de #838, sin work, ya no se sigue: el equipo lo cierra desde el tablero. Si `fix-issue` necesita información, el issue queda bloqueado con las preguntas y el email, como con cualquier issue asignado. Siempre aprueba una persona: la que decidió _Aprobar y desplegar_, a través de ronin, o un dev que revisa el PR.

#### 16.6 Del equipo: pedidos grandes y "No me sirve"

- **Al pasar al equipo,** la persona recibe un correo enseguida. El worker abre un **issue sin asignar** con label `ronin:portal`: lo que pide, por qué es del equipo, el análisis de ronin, el último prototipo y su diff si hubo, y la conversación. Al equipo le llega el correo con el enlace.
- **Al cerrarse el issue** en el tracker, el modelo lo lee (`ingestTracker`, en el tick o con el webhook `issues.closed`): un work que nunca se delegó termina enseguida, hecho o descartado según cómo se cerró. En la pasada siguiente del seguimiento (16.5), la persona recibe un correo y un mensaje en la conversación. Completado: `resolved`, "el equipo resolvió tu pedido". No planeado: `declined`, "decidió no hacerlo por ahora". Un pedido aprobado cuyo issue se cierra como no planeado sin PR también termina en `declined`. Si el equipo cerró el PR desde el tablero con un motivo y _Cerrar también el issue_ (15.15), o el issue con _Cerrar el issue_ y un motivo (15.11), ese motivo va en el mensaje y en el correo, con las mismas palabras que el comentario en GitHub: el tablero lo guarda en el pedido (`closeNote`, `noteClosing`) antes de cerrar el issue, así que ya está cuando el seguimiento ve el work cerrado, y lo quita si el cierre falla.
- **Cómo se cerró** lo dice el estado del work: `done` si se completó, `discarded` si no se planeó.

#### 16.7 Correos

Todos salen de la misma cuenta, `GMAIL_USER` / `GMAIL_APP_PASSWORD` (la de los bloqueos), con el nombre "ronin · Pedidos de ajustes", para todos los repos. A la persona: la invitación, el cambio de contraseña, cada respuesta de ronin, el prototipo listo, el paso al equipo, el recordatorio y el vencimiento de un pedido que espera su respuesta (16.15), el merge, el cierre del issue (o del pedido, desde el tablero) y, cuando el release que lo lleva termina de desplegarse, _Ya está en la aplicación_ (§18.6). Salvo la invitación y el cambio de contraseña, cada uno lleva su grupo (`PersonMail.topic`, #461): `answer` (lo que espera su respuesta y lo que escribe el equipo), `updates` (el resto) y `deployed`. La persona los prende o apaga en el portal (`POST /api/portal/mails`, `mails` en su cuenta, solo lo que difiere de `MAIL_DEFAULTS`: `answer` y `updates` apagados, `deployed` prendido). `sendPortalMails` y `sendRequestsMail` no mandan uno apagado y lo anotan en la actividad con `muted`. Al equipo: el issue de un pedido que es suyo y el PR que espera aprobación, a quien eligió esos avisos del repo en Ajustes → Notificaciones (§19.5). Mientras nadie elige, vale la lista `notifyTo` del bloque `portal` en la configuración del repo, y sin nadie, `NOTIFY_TO`. Nunca recibe los pedidos de otro repo. Las imágenes nunca van en el correo: el enlace lleva al portal. Un correo que falla queda en el log y no frena el pedido.

#### 16.8 API

En el listener público, solo con `PORTAL_URL` y `PORTAL_SESSION_SECRET` configurados:

| Ruta                                            | Qué hace                                                                                |
| ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /api/portal/login`, `/logout`             | Entrar y salir: `{ email, password }`                                                   |
| `GET /api/portal/me`                            | La persona, sus aplicaciones y cuántos pedidos le quedan hoy                            |
| `POST /api/portal/forgot`                       | Manda el enlace para cambiar la contraseña: `{ email }`                                 |
| `POST /api/portal/link`, `/password`            | Revisa un enlace y crea la contraseña con él: `{ token, password? }`                    |
| `GET /api/portal/requests`                      | Sus pedidos, el más nuevo primero                                                       |
| `POST /api/portal/requests`                     | Uno nuevo: `{ repo, app, text, images? }` (imágenes como data URLs)                     |
| `GET /api/portal/requests/<n>`                  | Uno, con la conversación                                                                |
| `POST /api/portal/requests/<n>/messages`        | Su respuesta, o un ajuste al prototipo: `{ text, images? }`                             |
| `POST /api/portal/requests/<n>/decision`        | Sobre el prototipo: `{ decision: 'aprobar' \| 'rechazar', text? }`                      |
| `POST /api/portal/requests/<n>/interview`       | Las respuestas de la entrevista: `{ answers, note?, images? }` (16.13)                  |
| `POST /api/portal/requests/<n>/skip`            | Lo pasa al equipo sin responder la entrevista o sin confirmar el resumen                |
| `POST /api/portal/requests/<n>/understood`      | Sobre el resumen: `{ ok: true }` lo confirma; `{ ok: false, text, images? }` lo corrige |
| `POST /api/portal/requests/<n>/cancel`          | Lo cancela, mientras nadie lo tomó (16.10)                                              |
| `GET /api/portal/requests/<n>/images/<archivo>` | Una imagen de la conversación                                                           |

La administración está en la API del tablero, solo para sus admins (la página es Ajustes → Usuarios, §19.4): `GET /api/portal-admin`, `POST /api/portal-admin/users`, `/users/<id>` y `/users/<id>/link` (15.9).

#### 16.9 Activarlo

1. En `.env`: `PORTAL_URL` (por ejemplo `https://pedidos.example.com`) y `PORTAL_SESSION_SECRET` (`openssl rand -hex 32`, distinto del del tablero). Opcional: `PORTAL_DATA_DIR` (`portal-data`). La sesión (30 días), los pedidos por día (5), el recordatorio (12 h) y el vencimiento (24 h) se cambian en Ajustes → General.
2. Desde Ajustes → Workspaces → el repositorio (§19.6), el bloque `portal` de cada repo que se ofrece, con sus aplicaciones. Quién del equipo recibe sus correos lo elige cada uno en Ajustes → Notificaciones; `notifyTo` queda como lista de respaldo.
3. nginx-proxy-manager tiene que pasarle al 3939 todas las rutas del dominio, no solo la de los webhooks.
4. `pnpm build` y reiniciar `ronin-server`. Las cuentas se crean desde el tablero.

#### 16.10 Cancelar un pedido (`cancel.ts`)

La persona puede cancelar un pedido mientras nadie lo tomó, con _Cancelar pedido_ en la cabecera y una confirmación:

- **Se puede:**
  - mientras ronin lo lee o espera su respuesta (`thinking`, `asking`, `answered`), también en la entrevista (`interviewing`, `confirming`);
  - alrededor del prototipo (`minor`, `proposed`);
  - mientras ronin reproduce un error (`reproducing`);
  - mientras espera la decisión de un dev (`awaiting-dev`, 16.5);
  - ya en manos del equipo (`big`), si su issue sigue sin asignar. Lo comprueba en GitHub al momento, y el issue se cierra como no planeado con un comentario que dice que la persona lo canceló. El cierre va después de contestar (#411): la persona no espera las tres llamadas a GitHub, y si falla queda en el log y el pedido sigue cancelado.
- **No se puede:**
  - aprobado o en `fixing`, porque su issue es de ronin;
  - del equipo, con el issue ya asignado a alguien;
  - terminado.
- **Un worker que seguía trabajando** en el pedido termina y lo deja cancelado (`updateUnlessClosed`, que también respeta un pedido que el equipo cerró, 16.15): no escribe su respuesta ni su prototipo y no manda correos. Si el issue del equipo se estaba abriendo justo entonces, lo cierra.
- **Cuenta para el tope diario:** cancelar no devuelve el pedido del día.

#### 16.11 Los pedidos en el tablero (#132)

Un pedido no tiene issue hasta que ronin lo abre, y algunos no lo tienen nunca. Por eso el tablero les da una página propia, _Pedidos del portal_, que ve cualquiera que vea el repo del pedido (§15, #106). Las cuentas son la otra pestaña de esa página, _Usuarios_, solo para admins.

- **La lista** (`/pedidos`) dice a quién espera cada pedido (`waitsOn`): la persona (`asking`, `proposed`), ronin (leerlo, el prototipo, abrir su issue, hacer el cambio), el equipo (su issue, o aprobar el PR) o nadie. En la barra lateral no tienen grupo propio: el issue de un pedido abierto lleva su número (`P-n`), y uno sin issue solo está en la lista.
  - **Los filtros (#158):** _Pendientes_ (los abiertos, el de entrada) | _Esperan a la persona_ · _ronin trabajando_ · _Esperan al equipo_ | _Cerrados_ · _Todos_. Los cerrados solo se ven en los dos últimos.
  - **De 25 en 25,** paginada en el navegador: con pocas decenas de pedidos alcanza, y `/api/requests` sigue trayéndolos todos. Cambiar de filtro vuelve a la primera página.
- **La ficha** (`/pedidos/<n>`):
  - las siete etapas (Pedido, Conversación, Prototipo, Aprobación, Issue, PR, Listo);
  - una tarjeta _Ahora_ con qué falta y quién lo hace, o la corrida en vivo;
  - la actividad;
  - la conversación como la ve la persona;
  - las capturas de un prototipo o de una reproducción, en pares de antes y después (la imagen `p<n>-antes-<i>` con `p<n>-despues-<i>`, `r<n>-error-<i>` con `r<n>-arreglo-<i>`). Se ven chicas y con un clic se abren en un comparador a pantalla completa (`ui/components/Compare.tsx`, #407): lado a lado o una a la vez, ← → entre pares y Esc para cerrar. El portal usa el mismo comparador;
  - lo que vio ronin para el equipo, con el diff de cada prototipo;
  - las corridas, incluidas las del issue y el PR que salieron del pedido;
  - **la pestaña _Issue y PR_ (#158),** cuando ya tiene issue (_Issue_ mientras no hay PR): lo mismo que la ficha del ítem (estado, labels, checks, review, slices, la descripción y la conversación, de `GET /api/items/<id>/detail`), con un selector entre el issue y el PR. _Revisar el PR_ abre su ficha en _Archivos_; comentar y las acciones siguen en la ficha. Con el issue en otro tracker (#501), es su trabajo en el tablero (`workItem`, `<workspace>/ENG-12`), también cuando ya está `done` o `discarded`: la ficha de un trabajo cerrado se abre desde el modelo (`closedWork`), con su último PR. El PR de un pedido que no lo guarda (uno grande) es el primero abierto o mergeado de su trabajo en el modelo (`withWorkPrs`), como `withTeamPr` con GitHub;
  - en el encabezado, _en la app desde <tag>_ cuando el release que lo llevó terminó de desplegarse (§18.6).
- **La ficha de ese issue o PR** dice "del pedido P-n", con enlace al pedido: por el número del issue o del PR, por la clave del trabajo de otro tracker, o por el trabajo al que pertenece el PR en el modelo (cualquiera de sus slices, `workOfChange`).
- **La lista** se busca en el navegador (`matchesRequest`): cada palabra tiene que estar en el número, el título, la persona, la aplicación, el repositorio, el issue o el PR. `P-12` es solo el pedido; `#12`, su issue o su PR; `12`, cualquiera. En _Hoy_, una corrida de un pedido abre su ficha, en esa corrida.
- **La actividad** junta tres cosas por hora:
  - **los mensajes**;
  - **los `events` del pedido.** `request.json` gana un registro al que solo se le agregan entradas, con tope de 200: cada worker lanzado (por el servidor o el tick), cada falla con la primera línea del error, la espera del turno de prototipo, la clasificación, la decisión, cada correo (a quién, el asunto y si salió), el issue, el PR, su cierre, la cancelación y el release que lo lleva: publicado, desplegado o fallado (§18.6). `noteEvent` nunca falla: una línea perdida no frena el pedido;
  - **las corridas.** El registro de cada corrida lleva `portalRequest` y su runId dice `p<n>`; las de antes se reconocen por su etiqueta, "pedido P-n". Las del issue y el PR del pedido se suman por su número.

  Los pedidos de antes de #132 no tienen eventos. Su actividad se arma con el veredicto y la decisión, y su issue va al final, sin hora.

- **Un reporte de error** (16.12) lo dice en la lista y en la ficha, tiene sus propias etapas (Pedido, Error, Reproducción, Issue, PR, Listo) y una pestaña _Reproducción_: cada intento con su resultado, lo que hizo ronin, la causa o lo que sospecha, las capturas, el test con su salida en rojo y en verde, y el diff (`GET /api/requests/<n>/reproduction/<intento>`).

#### 16.12 Reportes de error (`reproduce.ts`, #137)

Cuando la persona reporta algo que no funciona, `classify.ts` lo lee como **error** y deja los pasos para reproducirlo como los entendió. El pedido pasa a `reproducing` y el worker lo reproduce:

1. **En una copia de la app.** `runOnApp` en `domains/runtime/app-run.ts`, la parte de `makePrototype` que levanta la app desde la rama base, con instancia `portal-r-<n>` y un navegador por rol y tamaño de pantalla. Espera su turno en el presupuesto de apps (§11.11), como los prototipos.
2. **El agente (`portal-reproduce`)** sigue los pasos y captura el error (`error-N.png`). Después escribe un test que falla por ese error, antes de cualquier arreglo, como en TDD: directo en la capa donde está el problema si sabe cuál es (por ejemplo, un test solo sobre la API), o un e2e que sigue los pasos de la persona si no. Lo corre con los comandos del CLAUDE.md del repo, dentro del stack de la app (le pasa el `docker compose -p …` de esa instancia), y comprueba que falla por la razón que vio la persona.
3. **El arreglo, solo si es pequeño** (los mismos criterios que un "menor": sin esquema ni migraciones, dependencias, configuración, permisos ni otras apps). Lo hace, vuelve a correr el test (tiene que pasar a verde) y los de alrededor, y captura la pantalla con el arreglo (`arreglo-N.png`) si se ve.
4. **El supervisor guarda el intento** en `request.bug.reproductions`: si se reprodujo, los pasos, el test (`red`, y `green` solo si antes fue rojo) con el final de su salida, el arreglo (`small` o `big`, con su motivo), el resumen para el equipo y el diff (`proto/r<intento>.diff`, el test y el arreglo). Las capturas van a la conversación (`img/r<intento>-error-1.png`…) con su leyenda.

Según lo que salió:

| Resultado                                                                             | Estado                                                     | Qué pasa                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproducido, arreglo pequeño, test de rojo a verde y con diff                         | `awaiting-dev`, y `fixing` cuando un dev lo aprueba (16.5) | Un issue **delegado a ronin** con la reproducción y el diff, sin prototipo ni aprobación de la persona. `fix-issue` parte del test y el diff, y `progress.ts` lo sigue como uno aprobado (16.5): `ronin:auto-merge`, aprobación de un dev y `done` |
| Reproducido, cualquier otro caso (arreglo grande, test que no pasó a verde, sin test) | `big`                                                      | Issue del equipo (16.6), con los pasos, la causa, el test que falla y su diff                                                                                                                                                                      |
| No reproducido, y puede preguntar                                                     | `asking`                                                   | Le pregunta a la persona lo que necesita (cuenta para las 3 preguntas). Su respuesta vuelve a `classify.ts`, que lo intenta de nuevo: hasta 2 intentos                                                                                             |
| No reproducido, sin preguntas ni intentos                                             | `big`                                                      | Al equipo, diciendo que **no se pudo reproducir con datos de prueba**. Nunca se cierra como "no es un error": puede depender de datos reales. Un test que no falla va en el issue como lo que se intentó, no como prueba                           |
| La corrida falla dos veces, o la app no deja ni intentarlo                            | `big`                                                      | Al equipo, con el motivo                                                                                                                                                                                                                           |

La persona ve en el portal "Reproduciendo el error", luego lo que encontró ronin con las capturas, y recibe cada paso por correo. Los eventos `reproduced` (intento, si se reprodujo y si el test quedó en rojo, verde o sin test) y `failed` con paso `reproduce` quedan en la actividad.

#### 16.13 La entrevista de un pedido grande (`interview.ts`, #225)

Antes de pasar un pedido grande al equipo, ronin le hace a la persona las preguntas que el equipo le tendría que hacer, en un formulario: quién puede hacerlo, qué pasa en tal caso, qué queda fuera. Así el issue llega con las decisiones tomadas.

- **El agente decide** (`classify.ts`, la sexta acción, `entrevistar`): es grande, pero faltan decisiones que solo la persona puede tomar. Elige cuántas preguntas hacer (de una a cinco, lo mínimo que haga falta), las de negocio y nunca las técnicas, con opciones sacadas del código y de la app. Si no falta nada, `grande` directo. Con `entrevistar` deja también el motivo y el resumen técnico, así que el pedido ya es grande si la persona no responde. `parseQuestions` pasa las preguntas a la forma del portal: se queda con las primeras cinco, descarta una sin texto o con menos de dos opciones, recorta textos y hace los `id` únicos. Sin preguntas válidas, o pasado de las rondas, se vuelve `grande`.
- **Rápido después de la primera lectura:** las respuestas y las correcciones del resumen no vuelven a leer el código. Las lee otra tarea, `portal-interview` (`followUpRequest`), contra el análisis que ya hizo la primera lectura (`verdict.summary`, el motivo y la conversación). Corre en un directorio vacío, sin checkout ni `git fetch`, con sonnet y esfuerzo `low` por defecto (se cambian en la página de Claude de un workspace), y no espera turno en la cola del runner (`withSlots`). Tarda unos 10 s, contra ~50 s de una lectura completa. Puede decidir `grande` con el resumen, `entrevistar` (una segunda ronda, de hasta tres preguntas) o `revisar`: las respuestas cambiaron el pedido (resultó chico, o es otra pantalla), y entonces sigue la lectura completa. También sigue la lectura completa si esta falla. La página del portal consulta cada 2 s y, mientras tanto, dice «Suele tardar unos segundos».
- **Si sigue la lectura completa**, la conversación le llega con el formulario que dejó y las respuestas en palabras (`interviewText`), y «No sé» significa que esa decisión es del equipo. Decide `grande` con el resumen ya escrito con las respuestas, `menor` si resultó chico, o una segunda ronda solo si las respuestas abrieron una decisión nueva.
- **El portal** muestra el formulario debajo del mensaje de ronin: una opción, varias o texto, con «Otra» y «No sé». Abajo, el progreso, _Enviar sin responder_ y el cuadro de siempre para agregar algo con capturas. La persona recibe el correo «ronin te dejó unas preguntas».

- **Las preguntas** van en el mensaje de ronin (`questions`), cada una con su `id`, su tipo (`one`, `many` o `text`), el texto, una ayuda opcional, las opciones, si acepta «Otra» y si es opcional. Las de opciones siempre aceptan **«No sé, que lo decida el equipo»**. El pedido queda en `interviewing`.
- **Las respuestas** llegan como índices de opciones, el texto de «Otra», el de una pregunta de texto o «No sé». `readAnswers` las pasa a palabras contra las preguntas abiertas: rechaza una opción que no existe, «Otra» donde no se ofrece, dos respuestas a una de una opción y una pregunta obligatoria sin responder. La persona nunca escribe el texto de una opción. Se guardan en su mensaje (`answers`, cada una con su pregunta) junto a una nota y hasta 4 imágenes opcionales. El pedido vuelve a `thinking` y ronin lo lee de nuevo.
- **El resumen** lo escribe el agente con `grande` después de una entrevista (`entendido`: decisiones como tema → decisión, lo que queda fuera y lo que la persona dejó al equipo, como cada «No sé»). `parseUnderstood` lo valida; sin una sola decisión, o si la persona saltó las preguntas, el pedido pasa al equipo sin mostrarlo. Va en un mensaje de ronin (`understood`) y el pedido queda en `confirming`, con el correo «Revisa lo que entendí». Si la persona lo confirma, pasa a `big`, con el correo de siempre y el issue del equipo (16.6). Si lo corrige (con texto y, si quiere, capturas), su mensaje vuelve a `thinking` y el agente escribe el resumen entero otra vez con la corrección. Sin correcciones restantes, el portal solo ofrece confirmarlo.
- **Saltarla:** _Enviar sin responder_ lo pasa a `big` tal como llegó, con el veredicto que ya tenía. Desde el resumen, lo pasa con las respuestas.
- **Los topes son del servidor, no del agente:** 2 rondas de preguntas (`MAX_ROUNDS`), 5 preguntas por ronda (`MAX_INTERVIEW_QUESTIONS`) y 2 correcciones del resumen (`MAX_CORRECTIONS`). `request.interview` lleva las rondas, las correcciones y cómo terminó (`skipped` o `confirmed`).
- **Actividad:** el evento `interview`, con su paso (`asked`, `answered`, `summary`, `corrected`, `confirmed` o `skipped`) y la ronda.
- **Para el equipo:** `interviewRecord` junta las respuestas de cada ronda, el último resumen y cómo terminó (`confirmed`, `answered` o `skipped`). El issue del equipo (16.6) trae **«Lo que definió la persona»** después de «Lo que pide»: la tabla del resumen (o la de las respuestas si no hubo resumen), si la persona lo confirmó, lo que queda fuera, lo que decide el equipo y las preguntas y respuestas tal cual. Si saltó las preguntas, lo dice. El correo al equipo trae lo mismo en texto.
- **En el tablero** (16.11): la conversación y la actividad muestran las preguntas, las respuestas y el resumen; _Para el equipo_ muestra lo que definió la persona. Los eventos `interview` van como líneas cortas en la actividad.

#### 16.14 El equipo le escribe a la persona (`team-conversation.ts`, #353)

Antes, la conversación del portal era solo entre la persona y ronin. Mientras el pedido está en manos del equipo (`TEAM_HELD`: `awaiting-dev`, `approved`, `fixing` y `big`) y hasta que se cierra, el equipo y la persona se escriben sin que el pedido vuelva a ronin ni cambie de estado.

- **El equipo escribe** desde la pestaña _Conversación_ del pedido (`POST /api/requests/<n>/messages`, con texto e imágenes), con el permiso `acciones` del repo. El mensaje queda con `from: 'team'` y `by` (el login de quien escribió), y en la actividad (`team-message`).
- **La persona lo ve firmado «Equipo de desarrollo»:** quién escribió no sale del tablero. Le llega un correo («El equipo te escribió sobre tu pedido P-n») y, mientras el equipo tiene el pedido, la página se relee cada 15 segundos.
- **La persona contesta desde el mismo pedido,** pero solo después de que el equipo le escribió. La respuesta va con `to: 'team'`, la registra `person-reply` y **no la lee ronin**: el pedido no vuelve a `thinking`. Al equipo le llega un correo con el aviso `pedido-equipo`, y el pedido queda con `personReplied`: la lista dice «Ana respondió: leerlo» y espera al equipo hasta que alguien del equipo lo abre o le contesta. Al revés, mientras el último mensaje entre los dos es del equipo y el pedido sigue en `TEAM_HELD`, la fila trae `teamWrote: { by, at }` (`board.ts`), y el chip de estado dice «Respondido por el equipo»: reemplaza a «En el equipo» en un `big` y va debajo del estado en los demás.
- **Con GitHub:** si el pedido ya tiene issue, cada mensaje se copia como comentario de ronin («Equipo → persona» o «Persona → equipo»), con lo escrito citado y sin `@`. Así quien trabaja desde GitHub (ronin también, cuando implementa o atiende comentarios) tiene el contexto. Si todavía no tiene issue, la conversación entra en su cuerpo cuando se abre, con cada mensaje marcado igual.

#### 16.15 Cerrar desde el tablero y vencer sin respuesta (`team-close.ts`, `expire.ts`, #404)

Antes, un pedido que esperaba a la persona no vencía nunca, y el equipo no lo podía cerrar desde el tablero: solo decidía en `awaiting-dev` o cerrando el issue de un pedido que ya era suyo.

- **Cerrar pedido.** En _Ahora_, en la ficha de un pedido abierto sin issue que espera a la persona (`asking`, `interviewing`, `confirming`, `proposed`), que ronin respondió (`answered`) o que ronin está leyendo (`thinking`): `TEAM_CLOSABLE`. Con el permiso `acciones` del repo, el mismo que escribirle a la persona (16.14), y un motivo obligatorio (`POST /api/requests/<n>/close`, `{ reason }`). También uno grande con su issue (`big` con `issue`): primero guarda el motivo en `closeNote`, después comenta el motivo en el issue y lo cierra como `not_planned` con el token de quien lo cierra (`github-as-user.ts`), y recién entonces lo pasa a `declined`. Si GitHub falla, borra el motivo y el pedido queda como estaba. Si el seguimiento ve primero el work cerrado, lo declina con el mismo motivo (`progress.ts`), y `teamClose` no lo vuelve a declinar.
  - Queda `declined`, con el motivo en `closeNote` y un evento `closed` con `by` (quién lo cerró).
  - La persona recibe el motivo con esas palabras, en la conversación y por correo (`closedReply('declined', motivo)`, `closedMail`), como cuando un dev decide no hacerlo.
  - Un worker que seguía trabajando termina y no escribe nada (`updateUnlessClosed`). Los demás pedidos con issue se siguen cerrando desde el issue.
- **Vencimiento.** Los pedidos que esperan a la persona y los respondidos (`EXPIRING`). El tick, al empezar y para todos los repos a la vez, corre `expirePortalRequests` después de `sweepPortalRequests`:
  - **El reloj** corre desde el último mensaje de ronin, el que dejó el pedido esperando: la pregunta, el formulario, el resumen o el prototipo. Si la persona escribe, aprueba o pide un ajuste, el pedido sale de la espera. Si ronin vuelve a preguntar, empieza una espera nueva.
  - **A las horas del recordatorio (12, Ajustes → General):** un correo de recordatorio, uno por espera (el evento `reminded`), con el enlace y la hora en que se cancela, en el reloj del equipo (la zona horaria de Ajustes → Exploración).
  - **A las horas del vencimiento (24, Ajustes → General):** queda `cancelled`, con el evento `expired` (distinto del `cancelled` que pone la persona), un mensaje y un correo: «Cancelamos este pedido porque no tuvimos respuesta en 24 horas. Si todavía lo necesitas, puedes enviar uno nuevo.» En el portal, la barra de abajo lo dice en lugar de «Cancelaste este pedido».
  - **`answered`** se cierra a las mismas horas, sin recordatorio, porque nadie espera nada. Queda `cancelled` con `expired` (`answered: true`), y su mensaje no habla de falta de respuesta: «Cerramos este pedido. Si necesitas algo más, puedes enviar uno nuevo.»
  - **El recordatorio cumple lo que promete:** la cancelación es a las 24 h, o 12 h después del recordatorio si salió tarde, lo que sea más tarde. Así, un pedido que ya llevaba días esperando cuando esto se desplegó, o un tick que no corrió, recibe primero el recordatorio y nunca se cancela sin aviso. Con el tick cada 30 minutos, todo llega con hasta media hora de atraso.
  - **Las horas** se cambian en `.env` o en Ajustes → General (§19). Si el recordatorio quedara igual o después del vencimiento, no hay recordatorio.
  - **En el tablero,** _Ahora_ dice cuándo vence y si ya salió el recordatorio (`expiry` en la ficha).

#### 16.16 La bitácora de cada app (`domains/knowledge/knowledge.ts`, #412)

Los agentes del portal exploraban el repo de cero en cada pedido. La memoria de Claude Code se guarda según la carpeta de trabajo, y cada pedido usa un checkout nuevo, así que se perdía. La bitácora es lo que aprendieron, guardado por repo y app en el directorio de datos de ronin (`KNOWLEDGE_DATA_DIR`, un `bitacora.json` por app, con `withJson`). No va en este repo ni en el de producto, y no necesita PRs.

- **Qué guarda:**
  - **Pantallas** (`S1`, `S2`…): ruta, nombre, componentes, endpoints, entidades y cómo llegar (rol, viewport, pasos y el tramo del guion de capturas de #411 que llegó a ella).
  - **Trampas** (`T1`…): lo que costó y cómo se resuelve.
  - **Pedidos resueltos:** número, título, archivos y PR.
- **Quién escribe:**
  - `portal-request` y `portal-prototype` dejan `bitacora` en su JSON (`usadas`, `pantallas`, `trampas`, `borrar`), y `parseLearned` se queda con lo que tiene forma usable. `mergeLearned` junta una pantalla por su id o por su ruta y una trampa por su id, y las marca con el commit de la rama base del que salió el checkout (`baseCommit`).
  - Una pantalla del prototipo con `captura` guarda ese tramo de su guion (`guion.json`).
  - Los resueltos los anota `progress.ts` al mergearse el PR del pedido, con sus archivos (`getPrFileNames`), sin agente.
  - Si guardar falla, el pedido sigue igual.
- **Quién lee:** `portal-request`, `portal-prototype` y `portal-reproduce` reciben en el prompt un índice cercado (`knowledgeIndex`, hasta 4 KB) y el detalle en `bitacora.json` dentro de su carpeta de salida, porque corren sellados y no leen los datos de ronin (#257). La entrevista recibe solo el índice. Qué hacer con ella lo dice cada skill, en «La bitácora de la app».
- **Que no envejezca:** `staleIds` hace un `git diff --name-only <commit> <rama base>` por commit, sobre los archivos de sus entradas. Lo que cambió, o lo que se basa en un commit que el repo ya no tiene, va marcado _a verificar_ (`verificar: true` en el detalle). El agente lo confirma en el código antes de usarlo y, si sigue valiendo, lo vuelve a escribir.
- **Que no crezca:** `prune` borra lo que nadie usó en 30 días y deja como mucho 80 pantallas, 40 trampas y 50 resueltos por app (`LIMITS`), los usados más recientes.
- **Privacidad:** describe el código y la app. Las skills prohíben guardar el texto de un pedido o datos de personas. El resumen de un resuelto es el título del pedido.

**En las previews (#437).** Los trabajos de datos de una preview (§12) también la usan:

- **Qué reciben:** `preview-data-delta` recibe el índice. `prepare-preview-data` recibe además el detalle en su carpeta de salida y deja `bitacora` en su JSON.
- **El commit de lo que escriben:** el de la cabeza del PR (`saveLearned` con `commit`), no el de la rama base. `staleIds` compara los archivos de cada entrada entre su commit y la rama base. Lo que el PR cambió queda _a verificar_ mientras la rama base tenga otros archivos. Cuando el PR se mergea, aunque sea con squash, son los mismos y la entrada vale sin que nadie la toque. Si el PR nunca se mergea, sigue _a verificar_ hasta que se borra por falta de uso.
- **El catálogo de seeds sigue aparte:** describe los datos del seed y se invalida por su hash. La bitácora describe la app y el código.

**En las corridas que cambian código (#442, `domains/knowledge/code.ts`).** `fix-findings`, `implement-slice` y `fix-issue` (antes también `review-request`, `fix-comments`, `fix-comments-external` y `fix-internal-review`, hoy `fix-findings`) buscaban en el código de cero: leer código era lo que más tiempo se llevaba (36 % en `review-request`). La bitácora era sobre todo de pantallas, y a quien cambia código le falta dónde está cada cosa, cómo se conecta y cómo se prueba.

- **Zonas** (`Z1`…): una parte del código, con nombre, resumen, archivos, `connects` (endpoints, entidades, eventos, otras zonas) y `tests` (qué tests, con qué comando y servicios). `mergeLearned` junta una por su id o por su nombre. Hasta 60 por bitácora.
- **La bitácora del repo:** `knowledgePath(null)`, `<datos>/knowledge/<repo>/bitacora.json`, junto a las carpetas de sus apps. Guarda las zonas y trampas que no son de una app (una API, un paquete compartido, los hooks). No tiene pantallas.
- **Por acciones, no por archivo:** estas corridas no están selladas y corren como el usuario del agente, y lo que necesitan depende de lo que toca el PR. `withCodeKnowledge` les suma `knowledge.show` y `knowledge.learn` (`RunKnowledge` en `actions/executors.ts`) y una línea en el prompt que manda a la skill `code-knowledge`. Sin argumentos, `knowledge.show` devuelve el índice del repo y el de las apps que toca el PR (`appsTouched` sobre `ronin.app.json` y `git diff <rama base>...<commit>`, en el repo de ronin, nunca en el checkout del agente; un repo de una sola app, esa), y nombra las demás. Con `bitacora` e `ids`, el detalle. `knowledge.learn` pasa por `parseLearned` y `saveLearned`.
- **El commit:** el de inicio de la corrida (`startSha`). Lo _a verificar_ se mide contra ese commit, y lo que se escribe se basa en él, como en las previews.

**Encendido:** `knowledge` en la configuración del repo (`knowledgeOn`), con sus interruptores en Ajustes → Workspaces → el repositorio.

- `portalOff` apaga los pedidos de una app: el portal la usa por defecto.
- `previews` la prende en las previews de una app: apagada por defecto.
- `code: true` la prende en las corridas que cambian código, para todo el repo: apagada por defecto.
- Apagada, la corrida no la recibe y lo que aprende no se guarda.

### 17. Reuniones: de las notas al trabajo planificado (#62)

Las reuniones ya dejan notas escritas (las de Gemini en Meet, u otro agente), pero pasar de las notas a trabajo planificado era manual y muchas veces no pasaba. En la página _Reuniones_ del tablero, alguien sube las notas de una reunión y ronin propone el trabajo que sale de ellas: proyectos nuevos de Linear con sus issues, issues, y comentarios en issues que ya existen. **Nada se crea hasta que alguien lo apruebe ahí**: no hay borradores en Linear, y GitHub sigue siendo la fuente de verdad (§15.13).

```
src/domains/meetings/    el dominio: las reuniones, sus notas y lo que ronin propone
  extract.ts             el texto de un PDF (unpdf), un .docx (mammoth), texto o lo pegado
  meetings.ts            las reuniones: tabla meetings, y meetings/<n>/ con notes.txt y el original
  prompts.ts             lo que se le dice al agente que las lee
  proposals.ts           lo que propone, contrastado con las notas, los issues y Linear
  read.ts                la lectura: el contexto, el agente, las propuestas y el correo
  mail.ts                el correo al equipo
  worker.ts, launch.ts   el worker por reunión, su relanzamiento y reintentar
  routes.ts              sus rutas en el tablero, en Hono (/api/meetings/*)
  board.ts               la subida, la lista y la ficha
  approve.ts             aprobar (como la persona) y descartar
  sessions.ts            la sesión del agente que la lee, entre lecturas (#841)
```

#### 17.1 El recorrido de una reunión

Cada reunión es de **un** repo y se numera entre todos los repos (R-1, R-2…). Sus estados:

- `pending`: se subió; su worker la lee apenas haya un lugar.
- `reading`: ronin la está leyendo.
- `review`: propuso algo y espera que alguien lo revise.
- `empty`: no salió trabajo nuevo. No hay correo.
- `failed`: la lectura falló (por ejemplo, Linear no respondió). Desde la ficha se pide de nuevo.
- `done`: alguien aprobó una parte y se creó todo lo aprobado.
- `discarded`: alguien la descartó. Lo que ya se había creado queda creado.

#### 17.2 Subir las notas

- **Qué se acepta:** un PDF, un Word `.docx`, texto o Markdown (hasta 10 MB), o el texto pegado. De Google Docs se bajan como PDF o `.docx`. El tipo sale de los primeros bytes, nunca del nombre. Un PDF escaneado no tiene texto y se rechaza explicando por qué.
- **El archivo** viaja como data URL dentro del JSON, como las imágenes del portal: solo JSON pasa las defensas del tablero.
- **Dónde queda:** en `MEETINGS_DATA_DIR/meetings/<n>/` se guardan `notes.txt` (el texto extraído) y el original, con permisos 0600 y 0700. El registro de la reunión (sus propuestas, lo creado, su actividad) es la tabla `meetings` de Postgres (un documento `jsonb` por reunión, con `repo`, `hash` y `status` como columnas; el número y el control de notas repetidas van en una transacción con un lock de Postgres, #235). Es la única copia y **nunca va al repo del producto ni a GitHub**: las notas de una reunión dicen más de lo que debería decir un issue.
- **Sin duplicados:** se guarda un hash del texto normalizado, sin espacios ni mayúsculas. Las mismas notas en el mismo repo se rechazan, diciendo qué reunión las tiene. El control va bajo el mismo lock que el contador, así que dos subidas a la vez no pasan las dos.
- **Quién:** cualquiera que vea el repo en el tablero (#106) sube y ve sus reuniones. Una reunión de un repo que no ve no existe para esa sesión. La configuración fina (quién sube, quién aprueba) es #145.

#### 17.3 La lectura (`read.ts`)

El servidor lanza un worker por reunión al subirla. El worker espera un lugar como cualquier corrida (`withSlots`) y toma el lock de la reunión. El tick relanza las reuniones que quedaron en `pending` o `reading` sin worker vivo (`sweepMeetings`), igual que con los pedidos del portal.

El agente (`meeting-read`) es de solo lectura y corre en un checkout detached de la rama base. Tiene:

- **las notas**, con las líneas numeradas, en un archivo;
- **el contexto**, en otro archivo:
  - los issues abiertos de GitHub;
  - con Linear, **todos** los proyectos del equipo (también los completados y los planificados), sus ciclos y sus personas (`teamContext`);
  - lo que otras reuniones del mismo repo propusieron y nadie revisó todavía;
- **el código.**

El prompt marca ambos archivos como datos, nunca como instrucciones.

El agente responde con proyectos (cada uno con sus issues), issues, comentarios y lo descartado, cada uno con el motivo. Cada propuesta cita las líneas de las notas que la justifican.

**Una conversación** (#841): mientras la reunión espera revisión (`review` o `empty`) y nada de ella se creó, alguien con permiso para aprobar le pide a ronin un ajuste desde la ficha (`askAdjustment`). El mensaje queda en `messages`, la reunión vuelve a `pending` y la próxima lectura retoma la sesión del agente que la leyó (`--resume`, como el portal: `agent: { session, seen }`, la sesión en `meeting-R-<n>.agent`, junto al checkout). Esa lectura recibe solo lo que se pidió desde su última respuesta. Si la sesión ya no está, una lectura nueva recibe todos los pedidos y lo propuesto antes (`previous.json`). El agente escribe la salida completa otra vez, con `"respuesta"`: lo que cambió, que queda como mensaje de ronin. Un ajuste no manda correo. El tick borra la sesión cuando la reunión queda creada o descartada (`sweepMeetingSessions`).

`proposals.ts` contrasta la respuesta con lo que realmente existe y deja fuera, con un registro en el log, lo que no se sostiene. Nunca adivina un arreglo:

- una propuesta sin citas válidas;
- un comentario en un issue que no está abierto;
- un proyecto que ya existe en Linear;
- un proyecto de Linear o un líder que no son del equipo.

Sin Linear no hay proyectos, y sus issues quedan sueltos. Lo que es de otro repo se descarta: una reunión nunca cruza información entre clientes.

#### 17.4 Revisar y crear (`meetings/approve.ts`)

En la ficha, quien revisa marca qué propuestas quiere y puede cambiar:

- el título y la descripción;
- el líder de un proyecto;
- el proyecto y el ciclo de un issue;
- a qué ciclo pasa un issue comentado.

Desmarcar un proyecto desmarca sus issues, y los issues de un proyecto nuevo no se crean sin él.

_Crear seleccionados_ crea:

- **Proyectos** en Linear, con la key del repo (`createProject`): en el equipo, en el primer estado _Backlog_ del workspace y con su líder. Quedan a nombre del dueño de la key.
- **Issues y comentarios** en GitHub, **a nombre de quien aprueba** y con su sesión, como _Nuevo issue_ (§15.11.1). Los issues se crean sin asignar.
- **El proyecto y el ciclo** de cada issue, y el ciclo de un issue comentado: se encolan en `linear-assign` y se aplican cuando la sincronización los lleva a Linear (`applyLinearSoon`, y el tick para lo que quede).

Al final de lo creado va de dónde salió: la reunión, su fecha y quién lo aprobó. Nunca el texto de las notas.

El resultado de cada propuesta se guarda apenas se conoce:

- reintentar después de una falla parcial nunca crea dos veces lo mismo;
- una sesión de GitHub vencida corta todo, sin perder lo hecho, y la página pide entrar de nuevo;
- un lock por reunión evita dos aprobaciones a la vez.

La reunión pasa a `done` cuando se creó todo lo marcado. _Descartar_ la deja en `discarded`.

#### 17.5 Correos

Cuando ronin propone algo, le llega un correo a quien eligió _Propuestas de una reunión_ del repo en Ajustes → Notificaciones (`teamTo('reunion')`, §19.5; mientras nadie elige, `portal.notifyTo` o `NOTIFY_TO`). Nunca va a los participantes de la reunión. Lleva lo propuesto, lo descartado y el link a la ficha (`DASHBOARD_URL`), y **nunca el texto de las notas**. Sale de la cuenta de `GMAIL_USER` con el nombre "ronin · Reuniones". Un correo que falla queda en la actividad y no frena nada.

#### 17.6 API

Ver la tabla de 15.9: `GET|POST /api/meetings`, `GET /api/meetings/<n>`, `GET /api/meetings/<n>/original` y `POST /api/meetings/<n>/retry | aprobar | descartar`. Todas filtran por los repos que ve la sesión.

#### 17.7 Activarlo

- `MEETINGS_DATA_DIR` en `.env` (por defecto `meetings-data`). Es la única copia: hay que respaldarlo, como `PORTAL_DATA_DIR`.
- Para proyectos y ciclos, la key de Linear del repo (§15.13) con permiso de escritura. Sin ella, ronin propone solo issues y comentarios.
- Para el correo, `GMAIL_USER` y `GMAIL_APP_PASSWORD`, y quién del equipo recibe el aviso, en Ajustes → Notificaciones (§19.5). Para que el correo traiga el link, `DASHBOARD_URL`.

#### 17.8 Pendiente

- **Una fuente automática:** una carpeta de Drive o un correo reenviado, que entre por la misma puerta que la subida. Antes hay que probar si Gemini comparte las notas con una cuenta de fuera de la organización.
- **Configurar quién sube y quién aprueba:** la administración de usuarios de ronin (#145).

### 18. Despliegues (#158)

Los repos de producto despliegan publicando un release de GitHub: su workflow corre con el tag o con el release. Hasta ahora eso se hacía a mano en GitHub, y un pedido del portal terminado le decía a la persona "sale en la próxima actualización", sin saber cuándo. En la página _Despliegues_ del tablero, un admin publica el release de un repo, con todo lo mergeado o solo con los PRs que elija, y ronin sigue su workflow hasta el final.

**ronin no despliega nada por su cuenta:** sube el tag y crea el release. Construir y desplegar es del workflow de cada repo.

```
src/domains/deploys/  el dominio: deploy.ts no sabe quién lo llama
  deploy.ts          lo pendiente, el plan (con la prueba del cherry-pick) y la publicación
  follow.ts          el seguimiento del workflow: cómo terminó, al modelo
  store.ts           el registro: tabla deploys
  routes.ts          sus rutas en el tablero, en Hono (/api/deploys/*)
  board.ts           la página, el plan y la publicación del tablero
```

#### 18.1 Configuración

Un bloque `deploy` por repo en la configuración del repo. Un repo sin él no aparece en _Despliegues_ y no se despliega desde ronin:

```json
"deploy": { "prerelease": true, "selective": true }
```

- **`prerelease`:** el repo despliega pre-releases a otro lado (QA). El diálogo ofrece la casilla, y un pre-release se compara con el último pre-release.
- **`selective`:** un release puede llevar solo algunos de los PRs sin desplegar (18.3). Hace falta que el workflow del repo despliegue el commit al que apunta el tag aunque no esté en la rama. Un workflow que solo acepta commits de la rama lo rechazaría: ese repo va sin `selective`.
- **`auto`:** `{ "tag": "<patrón>" }`, los pedidos del portal se despliegan solos (18.9). Solo con `selective`: Ajustes → Workspaces → el repositorio no lo deja prender sin él.

La rama es la de `worktreeBaseRef`. La tabla `deploys` guarda el registro de lo que se publicó.

#### 18.2 Lo que falta desplegar (`pendingChanges`)

Un cambio por PR, del más viejo al más nuevo:

- **Los commits de la rama por primer padre** desde donde la dejó el último release del mismo tipo (su `merge-base` con la rama): un merge commit o un squash por PR, nunca los commits sueltos de adentro de un PR.
- **El número de PR** es el que da GitHub: el `mergeCommit` de cada PR mergeado en la rama (`listMergedPrs`). Hace falta porque un merge commit puede llevar solo el título del PR. Si GitHub no lo tiene, el `(#n)` del asunto o el `Merge pull request #n`.
- **Quedan afuera:**
  - lo que el release ya tiene por parche (`git cherry`), por ejemplo un PR que alguien aplicó a mano;
  - los PRs que llevó un release de _Solo elegidos_, siguiendo la cadena de registros (18.5) hasta un release cortado de la rama. Su commit en la rama no está en el release, pero el cambio sí.
- **De cada cambio:** sus archivos (el diff contra su primer padre), sus apps (por los `path` de `ronin.app.json`) y los pedidos del portal cuyo PR es.

#### 18.3 El plan (`planRelease`)

Lo que haría publicar, sin publicar nada:

- **El tag:** se escribe a mano. Letras, números, puntos, guiones y guiones bajos, y que no exista en el origen.
- **Todo:** el release va en la punta de la rama. Sin release anterior, va todo lo de la rama.
- **Solo lo elegido** (con `selective`):
  - los commits de esos PRs se aplican con cherry-pick sobre el último release, en el orden en que se mergearon; un merge commit, con `-m 1`;
  - se prueba en un worktree descartable (`.deploy-…` en el directorio de worktrees, que el barrido del tick no toca), que se borra al terminar. El commit que queda es el que se va a publicar;
  - si un PR no se aplica, el plan dice qué archivos chocan y qué PR sin elegir los cambió antes: _elige también #n_.
- **Devuelve** las apps, las notas (_Qué entra_, con los pedidos) y un `fingerprint`: el release base y la punta de la rama, o los commits elegidos.

#### 18.4 Publicar (`publishRelease`)

- **Uno por repo a la vez** (lock `deploy-publish`): dos a la vez se compararían con el mismo release anterior.
- **Vuelve a planear,** y rechaza si el `fingerprint` cambió desde el que se vio (se mergeó algo, o salió otro release). El tablero muestra el plan nuevo para revisarlo otra vez.
- **Empuja solo el tag** (`<sha>:refs/tags/<tag>`) y crea el release con `gh release create --verify-tag`. El título es el tag si no se escribió otro, y las notas, las del plan si se dejaron vacías.
- **Lo registra (18.5), lo anota en el modelo (18.6) y empieza a escribir su entrada de Novedades.** Si el tag subió pero el release falló, el registro queda igual, porque un workflow que corre con el tag puede estar desplegando ya, y el error lo dice.

#### 18.5 El registro (`store.ts`)

La tabla `deploys` de Postgres (#235: los cambios y los pedidos van en el mismo registro, como `jsonb` e `integer[]`; un cambio de estado toma la fila con `FOR UPDATE`). Es la única copia: respaldarla. Por cada release que publicó ronin: el repo y el tag, si es pre-release, si lleva todo o lo elegido, el release base, el sha, la URL, sus cambios (PR y asunto), sus pedidos, quién lo publicó y cuándo, y cómo terminó su workflow. GitHub tiene los releases; solo esto dice qué pedidos llevó cada uno.

#### 18.6 El seguimiento (`followDeploys`) y los pedidos

- **Quién lo sigue:**
  - **el tick,** con el paso `deploys`, solo en los repos con `deploy`;
  - **el webhook `workflow_run` (`completed`),** de un `push` o un `release`. El CI de un PR no cuenta. `scripts/init-webhooks.sh` suscribe el evento;
  - **la página _Despliegues_,** al leerla si hay uno en curso: en segundo plano y como mucho cada 20 s por repo (`followInBackground`, #504). La página no lo espera; la lectura siguiente, a los 10 s mientras hay uno en curso, ve lo que encontró.
- **Cómo se decide el estado:** sigue los runs del tag que tienen el sha del release.
  - todos terminaron bien (`success`, `skipped` o `neutral`): _desplegado_;
  - alguno falló: _falló_;
  - ninguno apareció en 2 horas: _sin workflow_ (el repo no despliega con ese tag).
- **Una sola vez** (#462): `checkDeploy` cambia el estado dentro del lock del registro (`updateDeploy`), y solo la llamada que lo cambió lo anota en el modelo. Antes de los correos, `claimNotice` pone `notifiedAt` (columna `notified_at`, migración 0013) con el mismo lock: quien lo pone, manda. El tick, el webhook y la página pueden mirar el mismo despliegue a la vez.
- **Los releases hechos fuera de ronin** (#462, `recordFoundReleases`): antes de seguir, el tick lista los releases de GitHub. Uno publicado después del registro más nuevo del repo, en las últimas 24 horas y sin registro, gana el suyo: `by: 'GitHub'` (`FOUND_BY`), modo `all`, y lo que trae desde el release anterior de su tipo (`changesBetween`, con las reglas de `pendingChanges`), con sus pedidos. Desde ahí se sigue como cualquiera. Todo bajo el lock de publicar: un release que ronin está publicando no se confunde con uno de afuera.
- **En el modelo** (#838, `model/releases.ts`, tabla `change_releases`, migración 0060): `deploys` no escribe en los pedidos. Al publicar (`recordRelease`) anota cada PR que lleva el release, con su tag y si es pre-release; al terminar (`settleRelease`), cómo terminó (_publicado_ otra vez si se vuelve a correr, _desplegado_ o _falló_) y cuándo. Cada escritura deja un evento `release.state`.
- **Los pedidos lo leen de ahí** (`portal/releases.ts`), en la misma pasada que sigue su work (`portal-progress`, que corre cuando hay un evento `release.state`). Un pedido suma el evento `deploy` por cada estado de un release que lleva su PR o una slice mergeada de su work. Cerrado como hecho (`done` o `resolved`), gana `deployed: { tag, at }` cuando todos sus PRs mergeados salieron en un release desplegado que no es un pre-release: el último. Un pedido grande cuenta así sus slices, sin leer el cuerpo de los PRs. Un pre-release (QA) solo se anota: nadie recibe un correo por algo que no está en producción.
- **Los releases que llevó un pedido** salen del modelo también para el anuncio (`requestsInRelease`): el pedido cuyo `pr` es, o cuyo work tiene un cambio en el release.

**Novedades (#462, `domains/deploys/novedades/`).** Lo que trae cada release, escrito para las personas del portal, en vez del changelog público que publicaba un repo aparte (el trabajo `update-changelog` y `changelogRepo` salieron de ronin). La migración 0015 marca como anunciados los releases de antes, con una entrada vacía: Novedades empieza con el release siguiente.

- **La entrada** (`store.ts`, tabla `portal_updates`, migración 0014), con un título y una descripción (los del correo), un ítem por cambio que se nota (título, texto, app, PR, sección `nuevo`/`correcciones`/`otros` y sus capturas), y los issues que nombra cada PR (`prIssues`) para marcar el ítem de un pedido grande.
- **Las capturas** (`media.ts`): la corrida devuelve los enlaces de las imágenes de cada PR. ronin baja solo las de GitHub de ese repo (`user-attachments`, un archivo del repo por la API, un enlace firmado), nunca un `antes-<n>`, solo imágenes y de hasta 8 MB, con su token, a `<PORTAL_DATA_DIR>/updates-media/<repo>/<tag>/`. El portal las sirve con la sesión, solo las que la entrada nombra (`GET /api/portal/updates/<owner>/<repo>/<tag>/images/<archivo>`). Estado: _escribiéndose_, _escrita_ o _falló_. `claimWriting` la toma una sola vez, y otra vez si falló (`MAX_ATTEMPTS`, 2).
- **Quién la escribe** (`write.ts`): la corrida `write-update` (skill `write-update`), sellada, con su carpeta de salida como checkout, en `<worktreeBasePath>/update-out/<tag>`: el usuario del agente no puede entrar al directorio de datos de ronin y el token de lectura para `gh pr view`. Recibe los PRs del release, las apps del portal con su carpeta de `ronin.app.json` y los títulos de los pedidos que trae. Deja un JSON, y `parseUpdate` se queda con lo que tiene forma usable (apps del portal, PRs del release, un resumen solo para una app con ítems). Si falla, queda _falló_ y un `notifyBlocker`.
- **Cuándo:** al publicarse (#838): `publishRelease` y `recordFoundReleases` lanzan un worker (`novedades/write-worker.ts`) que la escribe, salvo un pre-release o un repo sin portal; sin cuota espera al tick. Así suele estar escrita cuando termina el despliegue. El webhook `release` (`released`) corre el flujo `updates`, y el tick también (`updateJobs`), para lo que se perdió: los releases reales de los últimos 3 días sin entrada, o con una que falló y le queda un intento. Antes busca los releases hechos fuera de ronin (`recordFoundReleases`), para que tengan su registro.
- **El anuncio** (`announce.ts`): al desplegarse (`checkDeploy`), al terminar de escribirse y en cada tick mientras esté pendiente, hasta 24 horas. Espera la entrada hasta 15 minutos mientras se escribe (`WAIT_FOR_ENTRY_MS`), y hasta 2 horas si falló y le queda un intento (`WAIT_FOR_RETRY_MS`): el segundo llega con un tick posterior. Pasado eso, sale con los pedidos que trajo, según el modelo. Con `claimNotice` sale una sola vez. Va a cada persona con acceso a una app que trae algo, con cuenta activa y _Cuando sale una actualización_ prendido (`mails.deployed`). El correo es el mismo para todos (`novedades/mail.ts`, con el HTML de `platform/notify/portal-mail.ts`): el título y la descripción de la actualización, y el enlace a `/novedades/<owner>/<repo>/<tag>`. Si no trae nada que se note, nadie recibe correo.
- **En el portal** (`view.ts`, `GET /api/portal/updates`): una sola lista de los cambios que salieron, del más nuevo al más viejo y por día, sin versiones ni páginas por release: los últimos 14 días (`WINDOW_DAYS`), o los últimos 15 cambios (`MIN_CHANGES`) si en esos días salieron menos; lo anterior deja de aparecer solo. Cada cambio lleva la etiqueta de color de su app (`COLORS`), _Corrección_ si es de la sección `correcciones` (las otras secciones no se muestran), _Tu pedido_ si su PR es el de un pedido suyo o nombra el issue de uno grande, y sus capturas. Un release entra entero, sin pre-releases, para quien tiene acceso a al menos una de sus apps; sin entrada escrita, sus cambios son los pedidos que trajo. La respuesta trae `seenAt`, la visita anterior, para la línea de _lo que salió desde tu última visita_: el portal marca la visita (`POST /seen`) después de leer la lista. Filtra por app y _Solo mis pedidos_ en el navegador. El enlace del correo, `/novedades/<owner>/<repo>/<tag>`, abre la misma lista en los cambios de ese release, resaltados. El número junto a Novedades cuenta cambios.

#### 18.7 La página (`/despliegues`)

Para los admins, y para quien tenga _Desplegar_ en ese repo (Ajustes → Usuarios, §19.3); la API responde 403 a cualquier otra sesión.

- **Una tarjeta por repo con `deploy`:**
  - lo mergeado sin desplegar, con sus apps y "del pedido P-n". Con `selective`, cada PR tiene _Desplegar solo este_;
  - si el repo tiene `auto` y su última pasada no publicó por algo que lo impide, por qué (18.9);
  - los últimos 8 releases: _Latest_, _Pre-release_, _Solo elegidos_ y _Pedidos, automático_, cuándo, el estado de su workflow con un enlace a cada run, quién lo publicó y qué pedidos llevó;
  - un release publicado fuera de ronin dice _publicado en GitHub_.
- **El diálogo _Nuevo despliegue_,** como _Draft a new release_:
  - el tag a mano, con el último release (y el último pre-release) a la vista;
  - la casilla _Pre-release_ si el repo los usa;
  - _Todo lo de `<rama>`_ o _Solo lo que elijas_, con una casilla por PR;
  - el título y las notas, con _Generar notas_.

  Mientras se escribe, el servidor planea (`POST …/plan`, con 450 ms de espera): el tag, la prueba del cherry-pick ("✓ se aplica limpio sobre v…", o el PR que choca y el que falta) y las apps que cambian. _Publicar_ se habilita solo con un plan vigente y sin problemas, y manda su `fingerprint`.

- **Se relee cada 30 segundos,** o cada 10 mientras corre un workflow, y no mientras el diálogo está abierto.
- **Lo que lee de GitHub se guarda en caché:** el `fetch`, los releases y los PRs mergeados (`readRepo`) se vuelven a leer a los 60 segundos y, mientras tanto, la página sirve la lectura anterior (como 15.8). Lo pendiente que sale de cada lectura (`pendingChanges`, con `git log` y `git cherry`) se calcula una vez por lectura (`cachedPending`, #504). Publicar descarta las dos. El plan y la publicación leen siempre de nuevo, y el workflow en curso se sigue en segundo plano (18.6).

#### 18.8 Activarlo

1. `deploy` en el bloque de cada repo en la configuración del repo (18.1).
2. `scripts/init-webhooks.sh <url-pública>/api/webhooks/github`, para que llegue `workflow_run`. Sin el evento, el tick lo sigue igual, cada 30 minutos.

#### 18.9 Los pedidos se despliegan solos (`auto.ts`, #353)

Un paso del tick para cada repo con `deploy.auto`, solo en la pasada del cron, no con cada evento: así lo que se mergea entre ticks sale junto.

1. **Sin nada que desplegar no cuesta nada.** Primero mira los pedidos del repo en el modelo: si ninguno está `done` con su PR, sin `deployed` y sin un release (no pre-release, que no falló) en `change_releases`, termina ahí, sin `fetch` ni GitHub.
2. **El lote:** de `pendingChanges`, los cambios con pedidos. Lo que no es de un pedido no entra: sale en los releases a mano.
3. **El tag** (`tag-pattern.ts`): `{major}`, `{minor}` y `{patch}` se leen del último release (no pre-release) con el mismo patrón, y `{patch+1}` les suma. `{yyyy}`, `{mm}` y `{dd}` son la fecha del lote con el reloj del equipo (la zona horaria de Ajustes → Exploración), y `{n}` el primer número que no es un tag existente. Si el último tag no encaja, o el repo no tiene releases, no publica.
4. **El plan** es el de _Solo lo que elijas_ (`planRelease`, 18.3). Un PR que choca sale del lote y el plan se repite con el resto. Al equipo le llega un correo (`pedido-revisar`) con los archivos y lo que le falta, una vez por PR y base (`autoDeploy.skipped`). El tick siguiente lo vuelve a intentar.
5. **Publica** con `publishRelease`, como release (nunca pre-release: un dev ya aprobó cada pedido), con `by` igual a la cuenta de ronin. El lock `deploy-publish` hace que salga uno a la vez por repo; si está tomado, lo intenta el tick siguiente. De ahí en adelante es un despliegue como cualquier otro (18.6).

Lo que impidió publicar queda en el estado del repo (`autoDeploy` en `repo_state`), y la tarjeta de _Despliegues_ lo muestra. Se borra cuando un lote sale o ya no hay nada que desplegar.

#### 18.10 Más adelante

- _**Desplegar solo este**_ desde la ficha del pedido y desde la del PR mergeado.

### 19. Ajustes (#174)

Una página del tablero para cambiar la configuración de ronin sin tocar `.env` en el servidor, y sin reiniciar: los usuarios, sus permisos, sus correos, los repos y los valores que antes solo cambiaban en `.env`. Reemplaza a #145.

#### 19.1 Qué es

El engranaje junto a _ronin_, arriba de la barra lateral, abre `/ajustes/<sección>`. La barra lateral cambia por la de Ajustes, con _Volver al tablero_:

- **Tu cuenta**, para todos: _Perfil_ (nombre, correo, quién eres en el equipo de Linear de cada workspace, tema: `linearTeams` en `domains/workspaces/settings.ts`, guardado en `users.linear` por slug, o por repo donde el workspace no eligió equipo; lo elegido antes por repo vale hasta que se elige en el workspace, #713) y _Notificaciones_ (19.5).
- **Administración**, solo admins: _General_, _Workspaces_ (19.14), con sus integraciones (19.13) y una entrada por workspace, _Usuarios_ (19.3, 19.4), _Repos_ (19.6) con una entrada por repo, _Exploración_, _Previews_, _Instalación_ (19.7) y _Registro_ (19.8). Las direcciones de las secciones de antes (`integraciones`, `cuentas`, `agentes`, `conexiones`) llevan a la que las tiene ahora.

Cada campo se guarda al salir de él. Lo que ronin necesita del servidor (secretos, rutas, puertos, `RUNNER_ID`, `PREVIEW_PORT_RANGE`) solo se ve.

Las rutas (`/api/settings/*`) están en Hono, cada grupo con su dominio: quién puede qué, el JSON y los errores. Las de los workspaces, sus integraciones, los repos, las cuentas de Claude y General, en `domains/workspaces/routes.ts`, con `settings.ts`, `repos.ts` y `claude-accounts.ts`. Las de las personas (Usuarios, el _Acceso_ de cada workspace, Mi perfil, sus notificaciones y «Mis cuentas»), en `domains/access/routes.ts`, con `users.ts`, `workspace-access.ts`, `profile.ts` y `my-accounts.ts` (#834). La Autonomía, en `domains/develop/autonomy/routes.ts`.

#### 19.2 Valores: el del tablero, después el de por defecto

`platform/config/settings.ts` lista los ajustes que se cambian desde el tablero, cada uno con su campo en `config`, su tipo (número con su rango, sí/no, texto con su chequeo) y su valor por defecto. Desde #840 solo viven en la base: `.env` no los lee, y un ajuste vale lo guardado en el tablero o, si nadie lo cambió, el de por defecto del código. Son pocos a propósito:

- _General_: la sesión del tablero (7 días); del portal, la sesión (30 días), los pedidos por día (5), los prioritarios por día (1), el recordatorio (12 h) y el vencimiento (24 h); del tick, el intervalo (30 min) y las tareas a la vez por repo (3).
- _Exploración_: la zona horaria (`America/Tegucigalpa`), la ventana nocturna (`01:00-06:00`) y las funciones por noche (3).
- _Previews_: preparar los datos (sí), cuánto vive una preview (60 min; 0, no vence), cuántas a la vez por workspace (2) y cuántas apps a la vez en toda la instalación (4, el presupuesto de apps de §11.11).

El resto, que nadie cambiaba, volvió al código (#840) con los valores de por defecto de antes, y no se cambia en ningún lado: la caché de GitHub del tablero (60 s), el modelo y el esfuerzo por defecto (`opus`, `high`), el de los revisores de cada dimensión (`sonnet`), el tope de una corrida (30 min) y de un handler de webhook (120 min), las reviews externas a la vez (2), los límites de reintentos (`docs/BLOCKING.md`) y lo de cada corrida de exploración (3 funciones, 8 hallazgos, 2 ideas, la evidencia siempre a `ronin/evidence`). El modelo y el esfuerzo de cada nivel los elige el workspace (19.13), y un tipo de tarea puede tener los suyos (tabla `task_settings`): ganan sobre su nivel y pierden ante el bloque `agent` del repo (`agentModelFor`, `agentEffortFor`).

Lo que se cambia lo guarda `platform/config/settings-store.ts`: en Postgres (tablas `settings`, `task_settings` y `claude_account_plans`, con quién y cuándo, #235). Cada fila dice _Por defecto_ o _Cambiado en el tablero_, con el de por defecto al lado, y ofrece _Volver al de por defecto_.

- **Cómo llega a cada proceso:** `config.ts` los lee (con `await`, al cargarse) y los aplica sobre los de por defecto, así el tick, cada handler de webhook y cada worker arrancan con los valores del tablero. El servidor los vuelve a aplicar sobre el mismo `config` después de guardar uno: como `apps/api/http/auth.ts`, el portal y las lecturas de GitHub usan `config.dashboard` y `config.portal`, el cambio vale al momento.
- **Una base que no responde o un valor fuera de rango:** se ignoran con un aviso en el log y vale el de por defecto. Nunca tumba un proceso.
- **De a un cambio por vez:** con archivos, el lock de `withJson`; en la base, una transacción con un lock de Postgres (`pg_advisory_xact_lock`) que escribe solo lo que cambió.

#### 19.3 Usuarios del equipo y permisos (`domains/access/team.ts`, `domains/access/users.ts`)

El equipo entra con su cuenta de ronin (15.3). Desde #834 solo los roles de ronin dicen qué repos ve cada uno y qué hace en ellos; lo que le da GitHub no cuenta. Vive en la base (#663, `domains/access/team-store.ts`): cada persona es un `users` (nombre, correo, Linear), encontrada por su usuario de ronin (`users.login`, el login con el que entra, único y no su login de GitHub, `domains/access/people.ts`); su cuenta de GitHub es la que conecta en «Mis cuentas», y desde ahí lo que el modelo importa de esa cuenta es suyo; y su lugar en el equipo una fila de `team_members` (rol, su rol en cada workspace en `workspaces`, las excepciones por repositorio en `repos`, avisos, quién la agregó, cuándo se la vio); y el rol por defecto de cada workspace (`workspaceDefaults`) en `team_settings`. Se lee entero (`readTeam`, son pocos) y se escribe de a una persona (`withMember`, con su fila bloqueada), sin el objeto con forma de `people.json` de antes (#834). Lo que ese archivo guardaba por repositorio (un conjunto, oculto, _Personalizado_) y _Por defecto_ pasaron a roles con la migración `0056_team_roles_only`.

- **Rol:** Administrador o Miembro. Los de `DASHBOARD_ADMINS` son administradores de respaldo: no se les quita el rol desde la página, para que nadie quede afuera por un error. Nadie se quita el rol a sí mismo ni se saca de la lista.
- **Quién entra:** las personas de _Usuarios_ y los admins, nadie más (#834). Antes había una _Entrada_ ("quien tenga acceso en GitHub" o "solo la lista") y `DASHBOARD_ALLOWED_USERS`; ya no existen, y una `entrada` guardada en `team_settings` se ignora.
- **Permisos de un miembro, por workspace (#713):** subir notas de reuniones; aprobar lo que propone una reunión; las acciones del tablero (asignar a ronin, comandos, Archivos, fichas de exploración, nuevo issue, _Explorar ahora_); y desplegar. Los tres primeros salen de su rol en el workspace del repositorio (_Todo_, _Reuniones_, _Lectura_ o _Sin acceso_), que vale para todos sus repositorios salvo los que tengan el suyo (`roleIn` en `team.ts`). Sin rol elegido, el rol por defecto del workspace, y sin ese, _Por defecto_ (_Todo_). **Desplegar se da aparte**, en el workspace o en un repositorio: era solo de admins (§18) y ningún rol lo prende. _Sin acceso_ le saca los repositorios. Lo guardado antes repositorio por repositorio se sigue leyendo: un conjunto es el rol de ese repositorio, oculto es _Sin acceso_, y _Personalizado_ (que ya no se ofrece) el rol más cercano. Se cambia en la pestaña _Acceso_ de cada workspace (`domains/access/workspace-access.ts`); _Usuarios_ muestra el rol de cada uno en cada workspace.
- **Dónde se aplica:** `teamAccess`, en el listener del tablero: a los admins de `.env` y del panel, todos los repos; al resto, los repos sin los que su rol es _Sin acceso_, con los permisos de cada repo según su workspace (`repoWorkspaces` en `workspace-scope.ts`). Cada ruta que cambia algo pregunta `can(access, repo, permiso)` y responde 403 si no; la página además esconde lo que no se puede. `applyTeam` reescribe `config.dashboard.admins` y `allowedUsers` (lo que lee `apps/api/http/auth.ts`) al arrancar y después de cada cambio.
- **La lista:** quien entró alguna vez (el snapshot anota `lastSeenAt`, como mucho cada 10 minutos) o agregó un admin con _Agregar persona_. El _Acceso_ de un workspace muestra el rol de cada uno ahí y en cada repo.

#### 19.4 Usuarios del portal

Las cuentas del portal de pedidos (§16.2) están en la misma lista, con el rol **Usuario**, y un filtro _Todos · Equipo · Portal_. La página de una cuenta tiene lo que antes estaba en _Pedidos del portal → Usuarios_: nombre, apps donde puede pedir, pedidos por día, el enlace de la contraseña y desactivar. _Agregar persona_ pregunta si es del equipo o del portal. Usa la API de siempre (`/api/portal-admin`), que anota cada cambio en el Registro. `/portal` lleva a Ajustes.

#### 19.5 Notificaciones (`platform/notify/notifications.ts`)

Cada persona del equipo elige, repo por repo, qué correos de ronin le llegan, al correo de su Perfil. Nadie más los cambia; un admin los ve en la página de la persona. Son los cuatro correos al equipo:

| Aviso                     | De dónde sale                                                      |
| ------------------------- | ------------------------------------------------------------------ |
| Pedido para el equipo     | `domains/portal/issue.ts`: un pedido o un error que pasa al equipo |
| Pedido para revisar       | `domains/portal/progress.ts`: el PR de un pedido espera aprobación |
| Propuestas de una reunión | `domains/meetings/read.ts` (§17.5)                                 |
| Bloqueos                  | `notifier.ts`, el repo de la URL del issue                         |

`recipientsFor(repo, entry, aviso)` lo resuelve desde cualquier proceso:

- quien eligió el aviso para el repo;
- mientras alguien no elige, lo de antes: si su correo está en `portal.notifyTo` del repo (o en `NOTIFY_TO`, para los bloqueos), cuenta como suscrito;
- las direcciones de esas listas que no son de nadie del equipo siguen recibiendo;
- si con eso no queda nadie, `NOTIFY_TO`. Un correo nunca se pierde, y un repo nunca recibe lo de otro.

Cuando cada uno tiene su correo en el perfil, `portal.notifyTo` se puede vaciar desde _Repos_.

#### 19.6 Repos (`domains/workspaces/repos.ts`)

La página de cada repo está en la de su workspace (#611): _Repositorios_, en la página del workspace, abre cada uno en `/ajustes/workspaces/<slug>/<owner>/<repo>`, y Repos ya no está en la barra lateral. Un enlace a `/ajustes/repos/<owner>/<repo>` lleva ahí (el snapshot dice en qué workspace está, `integrations.workspaces`).

Cada repo vive en la base (#662), en la `config` de su proyecto: lo que se cambia aquí se escribe ahí. `repos.json` ya no se lee ni se importa: los repos se suman en la página de su workspace (`addRepo`), que los clona. Por repo: nombre en el portal, rama base, las apps de `ronin.app.json` (en el portal o no, nombre y descripción, exploración nocturna, proyecto de Linear de sus issues), la key de Linear (el nombre de la variable de `.env`; la key nunca pasa por el tablero), auto-merge en los PRs de ronin (`autoMerge`, §13; solo se escribe `false`), tareas en paralelo (`concurrency`, de 1 a 10; vacío: las tareas por repo de Ajustes → General), despliegues (prendido, pre-release, PRs elegidos), modelo y esfuerzo de los agentes del repo, y quitar correos de `portal.notifyTo`.

- Solo cambia el campo pedido, en la entrada tal como está guardada: lo demás queda igual.
- La lista entera pasa por las mismas reglas que la leen (`validateRepos`, de `loadRepos`) antes de escribirse; lo que no pasa no se escribe. Además: el portal nunca queda sin apps, no se agrega al portal una app que ya no está en `ronin.app.json`, y de `portal.notifyTo` solo se quitan correos.
- Su checkout y su cuenta de Claude también se cambian aquí. Los modelos por tarea de `agent` (`models`, `efforts`, `reviewWorkerModel`) todavía no tienen dónde cambiarse.

#### 19.7 Instalación (antes Conexiones)

Lo que ronin necesita de `.env` y no es una integración (#501): `RONIN_CONNECTIONS_KEY`, el secreto de los webhooks y las firmas de sesión. Solo si cada una está, nunca su valor. El token de GitHub y las cuentas de Claude pasaron a las integraciones de cada workspace (19.13, 19.14). El correo (`GMAIL_USER`, `GMAIL_APP_PASSWORD`) es de la instalación y está acá, en _Avisos_, con _Mandar prueba_.

#### 19.8 Registro

Cada cambio en Ajustes, del perfil propio a un repo, queda en el registro: la tabla `settings_log`. Cuándo, quién, qué, de qué a qué. Una línea por cambio, que nunca se reescribe; la página muestra las últimas 300.

#### 19.9 API

| Ruta                                                                                                          | Quién  | Qué                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/settings`                                                                                           | todos  | el perfil, las notificaciones y los equipos de Linear de la persona; a un admin, además los valores y los modelos por tarea |
| `POST /api/settings/profile`                                                                                  | todos  | `{ name?, linear?: { key, id } }`, el propio (`domains/access/profile.ts`)                                                  |
| `POST /api/settings/notifications`                                                                            | todos  | `{ repo, event, on }`, las propias, de un repo que ve                                                                       |
| `GET /api/settings/my-accounts`, `POST …/my-accounts/github[/remove]`                                         | todos  | «Mis cuentas»                                                                                                               |
| `POST /api/settings/values`                                                                                   | admins | `{ key, value }`; `null` vuelve al de `.env`                                                                                |
| `POST /api/settings/tasks`                                                                                    | admins | `{ task, model?, effort? }`                                                                                                 |
| `GET\|POST /api/settings/users[/<login>[/remove]]`, `GET\|POST /api/settings/workspaces/<slug>/access`        | admins | el equipo y el _Acceso_ de cada workspace (19.3)                                                                            |
| `GET /api/settings/repos`, `POST /api/settings/repos/<owner>/<repo>`                                          | admins | los repos (19.6)                                                                                                            |
| `GET /api/settings/connections`, `POST /api/settings/connections/mail`                                        | admins | 19.7                                                                                                                        |
| `GET /api/settings/accounts`, `POST /api/settings/accounts/<cuenta>`                                          | admins | `{ plan?, priceUsd? }`; `plan: null` vuelve a Max 5× (19.11)                                                                |
| `GET /api/settings/log`                                                                                       | admins | 19.8                                                                                                                        |
| `GET /api/settings/integrations`, `POST …/issues/github`, `…/issues/remove`, `…/code/token`                   | admins | las de un workspace, `?workspace=<slug>` (19.13)                                                                            |
| `GET\|POST /api/settings/workspaces`, `POST …/<slug>`, `…/<slug>/delete`, `…/<slug>/repos`, `…/<slug>/agents` | admins | los workspaces (19.14)                                                                                                      |

#### 19.10 Activarlo

Nada: los valores, las tareas, las cuentas, el equipo y el registro están en Postgres (#831). Es la única copia de lo que se cambió en el tablero: se respalda con la base.

#### 19.11 Cuentas de Claude, en la página de Claude de cada workspace (#234, #501, `platform/claude/claude-plans.ts`, `domains/workspaces/claude-accounts.ts`)

El plan que paga cada cuenta de Claude, para calcular en Métricas cuánto se aprovecha (#234).

- **Las cuentas:** una por `claudeConfigDir` de la configuración del repo, con el nombre que le da `accountName` (`.claude-northwind` → `northwind`; un repo sin `claudeConfigDir` usa `default`). También aparecen las que tienen uso registrado en `logs/usage/`, aunque ya ningún repo las use.
- **Por cuenta:** los repos que la usan, el plan, el precio al mes, el uso de ahora (la última medición, §15.6) y el directorio de configuración, que solo se ve.
- **El token** (`platform/claude/claude-tokens.ts`): el de `claude setup-token`, con el que corren los agentes de la cuenta (§7.3). Lo ponen y lo quitan los administradores (`POST /api/settings/accounts/<cuenta>/token` y `…/token/remove`). Tiene que empezar con `sk-ant-oat` y no tener espacios. Es la credencial de la conexión de la cuenta (`connections.credential_sealed`), sellada con `RONIN_CONNECTIONS_KEY` (#501, `integrations/registry/credentials.ts`). Los que antes guardaba `claude_account_tokens`, sellados con `DASHBOARD_SESSION_SECRET`, pasan una vez a su conexión (`migrateCredentials`); quitar uno lo saca de los dos lados, para que no vuelva. Pegar uno para una cuenta que todavía no tiene su conexión (la arma la importación) lo dice y no lo guarda. Al tablero solo vuelve `tokenSet`; el valor no va al navegador, al log ni al Registro, que anota «sin token → conectada» y al revés. Uno sellado con otro secreto no abre y la cuenta se ve sin token.
- **Planes:** Pro ($20), Max 5× ($100), Max 20× ($200), Team, Enterprise y Otro. Elegir un plan pone su precio de lista; los tres últimos no tienen y conservan el que había. El precio se puede cambiar a mano.
- **Una cuenta sin elegir cuenta como Max 5× ($100).**
- **Dónde queda:** con el resto de Ajustes (tabla `claude_account_plans`): `{ plan, priceUsd? }`, con el precio solo si no es el de lista. Una entrada editada a mano que no se lee cuenta como sin elegir. Cada cambio queda en el Registro.

#### 19.12 Respaldo por API: ya no existe (#421, #508)

Terminaba con una API key de la consola de Anthropic la corrida que la cuota de la suscripción cortaba (`apiFallback` en la configuración del repo, `ANTHROPIC_API_KEY_<REPO>` en `.env`, `--resume` con `--max-budget-usd`, un contador por repo). Se sacó con #508, por la regla de #501 (`docs/INTEGRATIONS.md` §4): no hay respaldo automático; sin cuota el trabajo espera (§15.6.1), y cambiar de agente lo decide su responsable.

- **Una configuración de repo** que todavía tiene `apiFallback` carga igual: `loadRepos` lo ignora y lo avisa una vez por repo en el log. La variable de `.env` no la lee nadie.
- **La base:** la migración `0025_drop_api_budgets` borra `api_budgets`. `runs.billing` se queda: las corridas que fueron por API siguen diciéndolo, y Métricas → Suscripción las sigue dejando fuera del uso del plan. El archivo `<SETTINGS_DATA_DIR>/api-budget.json`, si hay, no se lee ni se borra.
- **Las sesiones** que `run-config.ts` guardaba para `--resume` (`claude-sessions/` en los datos de ronin) ya no se guardan: la configuración de cada corrida se borra entera al terminar. Una carpeta que haya quedado no se lee.

#### 19.13 Las integraciones de un workspace (#501, `domains/workspaces/integrations.ts`, `pages/settings/Integrations.tsx`)

Con qué trabaja ronin, en una sección por rol, como dice el modelo (§4 de `docs/INTEGRATIONS.md`): **Issues** (una), **Código** (una) y **Agentes** (al menos uno), en la página de cada workspace. Los tres son obligatorios: `readiness` dice qué falta, el tick salta los repos del workspace hasta tenerlos y el snapshot lo lleva (`integrations`), para el aviso que el tablero pone arriba de cada página. Un administrador va desde ahí a Integraciones (a la página de la integración, si falta una sola), y el resto lee a quién pedírselo.

Cada sección dice si su rol está configurado y muestra como tarjetas las integraciones que puede tener (`CATALOG`, en el tablero): con su logo, de Simple Icons (CC0, `lib/logos.tsx`, en una sola tinta para los dos temas), y su estado para ese rol. Una tarjeta abre `/ajustes/workspaces/<slug>/<integración>` (`S.aj.integration`): `github`, con sus dos roles, y `claude`, con qué cuentas corren las tareas del workspace (`workspace_agents`). Las que todavía no están (GitLab, Codex) dicen _Próximamente_. Codex ya corre las tareas de un workspace, pero se conecta desde la terminal (`pnpm connections use-codex`, #921) mientras no tenga su página. Linear se elige para los issues desde su página, con _Usar Linear_ (#501, B6c). JIRA, desde la suya, con _Usar JIRA_ (#501): `…/<slug>/jira`.

- **GitHub, issues:** _Usar GitHub Issues_ pone la conexión de código como la de issues (`useGithubIssues`), y _Dejar de usar_ la saca (`stopUsingIssues`). Cada una deja un evento del workspace (`workspace.issues_chosen`, `workspace.issues_unset`) con quién, y una línea en el Registro.
- **GitHub, código:** la cuenta, si responde, cuándo vence el token y la cuota de la API, de una sola llamada a `/user` (sus headers `x-ratelimit-*`), y los repos del workspace. _Reconectar con otro token_ lo prueba contra GitHub antes de sellarlo, y el proceso de la API lo usa enseguida (`applyGithubToken`). Los demás procesos lo leen de nuevo cada minuto (`watchGithubToken`), así que el runner y lo que lance después van con el nuevo sin reiniciar. En modo personal no se cambia acá: es el de `gh auth token`, que `local.sh` vuelve a sellar en cada arranque.
- **Linear** (`domains/workspaces/linear.ts`): las conexiones de Linear, una por organización, con su API key sellada; se prueba con una sola consulta (`viewer`, `organization`, `teams`, `checkLinearKey`) antes de guardarla. El equipo del workspace va en `workspaces.issues_scope.linear` (`connectionId`, `teamId`, `teamKey`, `teamName`), con un evento `workspace.linear_team`. Las conexiones que arma la importación desde la configuración del repo (`config.apiKeyEnv`) toman su key de `.env` una vez (`migrateCredentials`), y al arrancar, y después cada minuto, la key sellada vuelve a esa variable (`applyLinearKeys`), donde la lee lo de Linear de hoy (`linearKey`). Elegir Linear para los issues del workspace todavía no se ofrece.
- **Claude:** las cuentas de Claude (19.11) y el modelo y el esfuerzo de cada nivel del workspace. Ya no tiene la sección _Modelo_ con el modelo general, el esfuerzo y el de los revisores: quedaron fijos en el código (#840). Vacío, el profundo dice _Por defecto (opus)_.

Ninguna respuesta lleva el valor de una credencial: solo si hay una y si abre con la clave.

#### 19.14 Workspaces (#501, `domains/workspaces/workspaces.ts`, `domains/workspaces/manage.ts`)

Una instalación puede atender a varios equipos, cada uno con su fuente de issues: un workspace por equipo, con sus repos y sus integraciones por rol. Las conexiones (las credenciales) son de la instalación, así que dos workspaces pueden compartir una: el mismo GitHub para el código, y otra conexión para los issues. También en modo personal.

- **Ninguno es especial** (#662): nada crea un workspace solo, tampoco el arranque. El primero lo crea alguien (`POST /api/settings/workspaces`, `{ name, slug }`) y toma las conexiones de la instalación, que la API arma al arrancar: su GitHub y todas las cuentas de Claude, con la global como agente por defecto. Los siguientes empiezan vacíos, con un GitHub propio sin credencial (#688); los issues se eligen a mano y sus agentes, en su página. Una instalación de antes conserva su `default` como un workspace más.
- **Donde no se nombra uno** (una llamada sin `?workspace=`, la CLI sin `--workspace`), vale el único que hay; con más de uno o con ninguno, hay que nombrarlo (`missingWorkspace`).
- **El slug se cambia** (`POST /api/settings/workspaces/<slug>`, `{ slug }`): lo que se guarda por slug se muda con él (los roles del equipo por workspace y su rol por defecto, las instrucciones de sus skills y las mejoras propuestas), y el viejo queda en `workspace_slug_aliases`: `workspaceBySlug` lo encuentra, y la página de Ajustes del slug viejo lleva al nuevo. Un workspace nuevo puede tomar un slug que solo era un alias.
- **Se borra cualquiera** sin repositorios ni trabajos: los repositorios que se quitaron de él se borran con él, salvo uno con pull requests de antes, que lo impide.
- **Un repo está en un solo workspace** (#713): no se mueve. Para pasarlo a otro se quita (`…/<slug>/repos/remove`) y se agrega en el otro (`…/<slug>/repos/add`): `addRepo` lo restaura ahí con sus trabajos y pedidos (`project.restored`, con de dónde a dónde). Uno que sigue en otro workspace no se agrega: el error dice en cuál está.
- **Los agentes** (`…/<slug>/agents`, `{ connection, on }`): uno que se saca no vuelve solo. **El de por defecto** (`{ connection, default: true }`) corre las tareas de todos sus repos (#713): `reposInDb` le pone a cada entrada la carpeta de su cuenta (`claudeConfigDir`) y el modelo y el esfuerzo del workspace (`workspaces.agent`, `…/<slug>/agent`, `{ model?, effort? }`), que ganan sobre los del repo. Así `repoAgent` sigue sin preguntarle al registro.
- **El tablero configura Claude y Linear solo por su credencial** (#713): la página de Claude conecta la cuenta del workspace con su token (`…/<slug>/claude`, `{ token }`: a la cuenta que corre sus tareas, o a una nueva `/claude/<slug>`) y la quita (`…/<slug>/claude/remove`); la de Linear, una conexión de una sola organización por workspace (`integrations/linear/key`, que rechaza otra mientras haya una, y `integrations/linear/remove`, que también saca el equipo, los issues si eran de Linear y el `linear.apiKeyEnv` de sus repos). La de JIRA, igual: una conexión por workspace (`integrations/jira/key` con `{ site, email, token }`, guardados juntos y cifrados; `integrations/jira/project`, el proyecto, en `issues_scope.jira`; `integrations/jira/remove`), compartida con otro workspace del mismo sitio y la misma persona (`domains/workspaces/jira.ts`). Conectada, una credencial no se pisa con otra: se quita y se pone la nueva, igual que el token de GitHub y _Mis cuentas_.
- **Borrar** solo uno vacío, sin trabajos ni pedidos de antes.
- **Qué falta** se calcula por workspace (`workspacesReadiness`): el tick salta los repos del que no está listo, y el snapshot trae `integrations.workspaces`, solo los de los repos que la persona ve, para que el aviso diga cuál está parado.

Cada cambio queda en el Registro y en los eventos del modelo, con quién. El CLI hace lo de Integraciones de un workspace con `--workspace <slug>`, y `connections next` dice los pasos de cada uno.

En el tablero (`pages/settings/Workspaces.tsx`): la lista en `/ajustes/workspaces`, una tarjeta por workspace con su estado y _Configurar ›_, y _Nuevo workspace_ (el slug sale del nombre). La barra lateral lista cada workspace debajo (el snapshot trae `integrations.list` a los admins). Cada uno se abre en `/ajustes/workspaces/<slug>` (`S.aj.workspace`): sus integraciones (19.13), sus repos (_Mover a…_, _Sumar un repo_), el nombre y _Borrar_; y cada integración, en `/ajustes/workspaces/<slug>/<integración>`. Las direcciones de _Integraciones_, que fue una sección aparte (`/ajustes/integraciones[/<integración>][?w=<slug>]`), llevan ahí. El aviso dice qué workspace está parado (`integrations.workspaces`) y lleva a su página. Su página tiene pestañas (#713): _General_ (sus integraciones, su nombre y _Borrar_) y _Acceso_ (`WorkspaceAccess.tsx`, §19.3), en `/ajustes/workspaces/<slug>[/acceso]`. Sus repos siguen en la página de su integración de código (`WorkspaceRepos.tsx`).

### 20. Métricas (#222)

Una sección del tablero, solo para admins, para entender cómo se mueve el trabajo en los repos: cuánto entra y cuánto sale, cuánto tarda, quién lo lleva y dónde se traba. Sirve para mirar la carga y los cuellos de botella, no para rankear personas.

#### 20.1 Qué se cuenta

- **Resuelto:** un issue cerrado como completado. Uno cerrado como _not planned_ (o duplicado) se cuenta aparte y no entra en ningún tiempo.
- **Tiempos en días corridos:** un fin de semana cuenta.
- **Tiempo de resolución:** de que se abre el issue a que se cierra como completado.
- **Hasta la primera review:** desde el primer pedido de review, pero no antes de que el PR salga de draft; sin pedido, desde que estuvo listo. Una review del propio autor no cuenta.
- **Por persona:** cada persona asignada a un issue se lleva el crédito. Lo que se cuenta:
  - lo que tiene abierto, y cuánto de eso lleva 14 días sin moverse;
  - lo resuelto y su mediana;
  - sus PRs mergeados;
  - las rondas de review: cuántas reviews pidieron cambios por PR;
  - las reviews que hizo y cuánto tardó en hacerlas, desde que se las pidieron;
  - los PRs que esperan su review.

  Las cuentas `[bot]` quedan afuera. ronin tiene su propia fila, sin las columnas de quien revisa.

- **Despliegues:** los releases publicados que no son _prerelease_. Un PR mergeado sale con el primero que viene después de su merge.
- **ronin:**
  - qué parte de lo resuelto es suyo;
  - cuánto terminó sin un bloqueo en el modelo;
  - sus PRs mergeados sin pedido de cambios;
  - sus intentos de fix: los labels `ronin:attempts-<n>` que recibió o, desde #501 (B2c), los intentos de su cambio en el modelo;
  - por qué se bloqueó, agrupado por la causa de cada bloqueo (20.3).

Todo se calcula en `domains/metrics/compute.ts`, que es puro: los números se prueban ahí, sin las integraciones ni la base. Las rutas (`/api/metrics`, `/api/metrics/subscription`, solo administradores) están en `domains/metrics/routes.ts`, en Hono.

#### 20.2 De dónde salen los datos (`domains/metrics/sync.ts`, #839)

Del trabajo de cada workspace, por los contratos de sus integraciones (`platform/integrations/contract/activity.ts`), no de GitHub directo:

- **Los issues son los del tracker del workspace** (`activity` del contrato de issues, opcional): cuándo se abrieron y cerraron y cómo, a quién están asignados, sus labels y, donde el tracker lo dice, cuándo se reabrieron. GitHub Issues los lee repo por repo, por GraphQL (`github/activity.ts`); Linear, los del equipo (`linear/activity.ts`), sin las reaperturas, que pedirían la historia de cada issue. Un cancelado o duplicado de Linear cuenta como _not planned_.
- **Los PRs y los releases son los de los repos del workspace** en su conexión de código (`activity` y `releases` del contrato de código, opcionales): los pedidos de review, las reviews enviadas, cuándo salieron de draft y los issues que cierran. Los intentos de un PR son los de su cambio en el modelo.
- **Dónde se guarda:** una fila por issue, PR o release en `metrics_items` (migración 0058), por workspace; dónde quedó cada lectura, en `sync_cursors` (`metrics:works:<repo>`, `metrics:changes:<repo>`). Un tracker con un alcance propio (un equipo de Linear) ignora el repo y cuenta los mismos issues, que se guardan una vez.
- **Quién es cada persona:** su usuario de ronin cuando una cuenta suya está enlazada (`identity_accounts`, o quién es en Linear en _Mi perfil_), así sus issues de Linear y sus PRs son una sola fila; si no, como la nombra la integración. **Lo de ronin sale del modelo** (`roninsOwn`, en `read.ts`): un issue cuyo trabajo ronin tomó (en curso, en revisión o hecho) o para el que abrió un cambio es de ronin, aunque el tracker lo tenga asignado a una persona, y un PR que es un cambio del modelo también. Con Linear ronin escribe con la key de una persona, y el tracker no los distingue. La fila de ronin se llama como su cuenta de GitHub, o `ronin` sin ella.
- **Por incrementos:** cada lectura pide solo lo que cambió desde la anterior, con 5 minutos de solapamiento. La primera trae 180 días, más todo lo abierto aunque sea más viejo.
- **Cada cuánto:** como mucho cada 10 minutos por workspace, lo pida quien lo pida. Mientras lee, sirve lo que tiene. Si falla, se queda con eso y con el error, que la página muestra. Los archivos de `METRICS_DATA_DIR` ya no se leen.

#### 20.3 Los bloqueos (`domains/metrics/blocked.ts`, #839)

Salen de los bloqueos del modelo (`blocks`) de los trabajos de los repos que se ven; el de un cambio es de su trabajo. Cuentan los que frenan a ronin y esperan a una persona: los de `ronin:blocked` (`labeled`) y las escrituras al tracker que fallaron (`write_failed`, `write_expired`). No cuentan la cuota, que vuelve sola, un trabajo sin responsable ni un issue cerrado afuera.

Cada bloqueo que abre ronin guarda su causa (`blocks.cause`, migración 0057): la que `notifyBlocker` recibe de quien bloquea (`BlockCause`, en `platform/notify/notifier.ts`), y el bloqueo del modelo la toma del estado local junto con la frase. Las causas son las del planificador (`BlockReason`), `needs_info` y `exception`, y Métricas las agrupa como `docs/BLOCKING.md`. A los bloqueos de antes la migración les pone la causa que dice su frase. Un `ronin:blocked` puesto a mano no tiene causa y se cuenta como _Sin motivo registrado_. Los bloqueos de antes del modelo (el registro `bloqueos.json`, que se dejó de escribir) no se cuentan.

#### 20.4 API

| Ruta                                               | Quién  | Qué                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/metrics?days=7\|30\|90&workspace=<slug>` | admins | el período (30 por defecto) comparado con el anterior, de todos los workspaces que ve o de uno: los totales, las barras por día o por semana, la distribución de los tiempos, la tabla por persona, la salud del flujo, los despliegues y lo de ronin; en `workspaces`, los que se pueden elegir, y en `sources`, de cuándo es la lectura de cada workspace y su error. Cada issue y PR de las listas trae `id` (cómo lo abre el tablero) y `key` |
| `GET /api/metrics/subscription?account=<account>`  | admins | el aprovechamiento de cada cuenta de Claude, o de una (20.7)                                                                                                                                                                                                                                                                                                                                                                                      |

#### 20.5 La página (`/metricas`)

La entrada _Métricas_ de la barra lateral, solo para admins (`access.admin` del snapshot), abre `/metricas`. Lleva el período (7, 30 o 90 días) y el workspace. Se vuelve a pedir cada 5 minutos mientras está abierta. Ocupa también la columna del contexto.

Está en cinco bloques:

- **El resumen:** seis números, cada uno con su variación y su tendencia.
- **Movimiento:** los issues nuevos y resueltos con la línea del backlog, y la distribución de los tiempos de resolución.
- **Por persona:** una tabla ordenable. Al tocar una fila se abren sus resueltos por barra y sus issues abiertos, el más quieto primero, cada uno con un enlace a su ficha.
- **Salud del flujo.**
- **ronin.**

La página no calcula nada: solo dibuja la respuesta de la API.

Una segunda pestaña, _Suscripción_ (`/metricas/suscripcion`), dibuja `GET /api/metrics/subscription` (20.7), con un filtro de cuenta:

- **Por cuenta:** su plan con un enlace a la página de Claude del workspace `default`, y cinco números: esta semana partida en ronin y otros, la proyección, el aprovechamiento, las ventanas de 5 h y el rinde.
- **Cuatro tarjetas:**
  - el uso acumulado de la semana, con ronin y otros apilados, la proyección punteada y la última medición;
  - el cierre de las últimas semanas;
  - el gasto por tarea y por repo;
  - el costo por resultado.
- **Colores:** ronin en `--repo-0` y otros en `--repo-1`, el par validado para daltonismo y contraste en los dos temas. Sin estimado de ronin todavía, el uso va entero en `--faint`, como _Toda la cuenta_.
- **Hover y tabla:** cada gráfico tiene hover y _Ver como tabla_.
- **En el teléfono:** los gráficos usan otro ancho, con menos marcas en los ejes y texto más grande, y las tarjetas van apiladas.

#### 20.6 Activarlo

Nada más que la base: lo que se lee de las integraciones está en `metrics_items` y los bloqueos, en el modelo. Un workspace cuya integración no tiene `activity` no suma issues o PRs.

#### 20.6b Pedidos (#428, `domains/metrics/requests.ts`)

La pestaña **Pedidos** (`/metricas/pedidos`, `GET /api/metrics/requests?days=&repo=`, solo admins) calcula, con funciones puras como `compute.ts`, cómo se atienden los pedidos del portal de los repos que se ven. Usa los pedidos como los guarda el modelo (`listRequestRecords`, #839), los nombres de las cuentas (`listUsers`) y, para el dueño de un pedido grande, los asignados de su issue en lo que Métricas tiene del trabajo (`teamDataOf`). No hay una acción para «tomar» un pedido: el dueño es el asignado, y en un pedido chico, el dev que decidió.

- **Cómo termina** (`ending`): `closed` con `done` es _entregado_ (`resolved` también llega como `closed`), `closed` con `declined` es _declinado_, `expired` es _vencido_ o, con `answered`, _respondido por ronin_, y `cancelled` es _cancelado_. Sin ninguno sigue abierto.
- **Los tramos** (`stretches`), cada uno con de quién es la espera: _leer_ (creado → primer `classified`), _prototipo_ (`classified` minor → primer prototipo), _reproducir_ (`classified` error → primer `reproduced`), _aprobar_ (el último mensaje de ronin antes de la decisión → `decision`), _decidir_ (la aprobación, o la última reproducción, → `devDecision`), _hacer_ (`devDecision` → `closed` done), _grande_ (su issue del equipo → `closed`) y _desplegar_ (`closed` done → `deployed`). Cada tramo cuenta en el período en que termina.
- **El equipo:** decisiones por `devDecision.by`, grandes por asignado, mensajes por `team-message`, prioridades quitadas por `priority-removed` y cierres desde el tablero por `closed.by`.
- **Las cuentas:** pedidos, entregados, prioritarios (por `priority.at`), quitados y cancelados o vencidos.
- **Ahora** (no por período): los que esperan a un dev hace más de 24 h, los grandes sin asignado y los que tienen `personReplied`, los más viejos primero, hasta 10 de cada uno.

#### 20.7 Suscripción (#234, `domains/metrics/subscription.ts`)

Cuánto se aprovecha el plan de cada cuenta de Claude (19.11), contando todo lo que usa la cuenta, sea ronin o no, y qué parte es de ronin. `domains/metrics/subscription-view.ts` lee los archivos y `computeSubscription` calcula, sin tocar nada más: los tests le pasan historiales y corridas inventados.

- **La cuota:** cada medición de `logs/usage/history/<cuenta>.jsonl` (§15.6) trae el % usado de la ventana semanal y de la de 5 h, y cuándo se reinicia cada una.
  - Las mediciones se agrupan por semana según su `resetsAt`. Dos que difieren en menos de 2 h son la misma semana.
  - Una semana cerró cuando su `resetsAt` ya pasó. Su cierre es la medición más alta, porque el uso es acumulado.
  - Sin corridas de ronin no hay mediciones, así que el uso de otros entre dos corridas aparece recién en la siguiente. La respuesta dice de cuándo es la última (`lastMeasuredAt`).
- **Esta semana:**
  - el % usado;
  - la serie acumulada, una entrada por medición;
  - la proyección: el ritmo desde la medición más cercana a 48 h antes de la última (o desde el inicio de la semana, en 0), llevado hasta el reinicio, y qué día se agota si llega al 100 %;
  - las ventanas de 5 h que pasaron del 90 % y las veces que se topó el límite.
- **Las semanas cerradas:** las últimas 8, cada una con su cierre, la parte de ronin, la de otros y lo que quedó sin usar. El aprovechamiento es el promedio de los cierres de las últimas 4.
- **La parte de ronin es un estimado:**
  - Entre dos mediciones, ronin sabe cuánto gastó: el `costUsd` de cada corrida, repartido parejo en su duración.
  - Los intervalos se juntan hasta que ronin gastó al menos $1 en ellos, porque la cuota viene en % enteros.
  - Cuando solo ronin usa la cuenta, cada intervalo da cuánta cuota mueve un dólar; si alguien más la usa a la vez, ese número solo sube. Por eso se toma el percentil 25 de las últimas 4 semanas como la tasa de ronin, por cuenta y no por modelo, porque `costUsd` ya pesa el modelo igual que la cuota. Hacen falta al menos 4 intervalos; antes, `ronin` y `others` vienen en `null`.
  - En cada intervalo, ronin se lleva la subida hasta lo que explica su gasto, y el resto va a otros.
  - El primer tramo de una semana cuyo historial empieza a mitad de semana no entra en la tasa: tiene uso de antes de que ronin midiera nada.
- **Rinde:** lo que habrían costado en la API las corridas de ronin de los últimos 30 días, dividido por el precio del plan. Solo cuenta ronin. Sin precio, `ratio` es `null`.
- **En qué se va:** el `costUsd` de los últimos 30 días, por tipo de tarea y por repo.
- **Cuánto cuesta cada resultado**, en los últimos 30 días y solo con lo que ronin trabajó:
  - un issue resuelto: sus corridas y las de los PRs que lo cierran, con sus reviews;
  - un PR mergeado: las suyas y las de los issues que cierra;
  - un pedido del portal: las suyas.

  Cuentan también las corridas que fallaron. Los issues y los PRs salen de lo que Métricas ya leyó de GitHub (20.2).

### 21. Tiempos (#235, etapa 1)

Antes de optimizar nada se mide. `platform/timing.ts` abre una medición (`measure`, un `AsyncLocalStorage`) y cualquier código que corre adentro suma sus tramos con `timed(nombre, fn)` sin que se lo pasen. El tramo `github` suma las llamadas con `gh` de `platform/github/` (`gh-call.ts`) y las de `fetch` del tablero (como la persona, sus permisos, los usuarios). Desde #370, cada llamada cuenta también en `github:<operación>`, con la función de ronin que la hizo (`listAllOpenRoninPrs`, `getIssueBody`…). La función sale del stack (`githubCaller`, salteando los envoltorios `gh`, `ghApi`, `githubFetch`…), así que ninguna llamada tiene que nombrarse. Los tramos que corren a la vez se suman, así que el de GitHub dice cuánto se gastó ahí, no cuánto se esperó.

- **Cada request de `/api/*`** (`apps/api/http/timing.ts`, en los dos listeners):
  - responde con `Server-Timing`, con el total hasta la cabecera y cada tramo con sus llamadas;
  - si pasa de `SLOW_REQUEST_MS` (500), deja una línea `slow_request` con la ruta (sin números ni ids: `/api/portal/requests/:n/interview`), el estado y los tramos.

  Quedan afuera los archivos de la web y los streams en vivo (`text/event-stream`).

- **Resumen por ruta:** cada 10 minutos, una línea por ruta en `logs/timings/<día>.jsonl` con la cantidad, los errores 5xx, el total, el máximo, el tiempo en GitHub, el de cada operación (`githubOps`) y cuántos requests cayeron en cada tramo (`≤25, 50, 100, 250, 500 ms, 1, 2.5, 5, 10 s` y más). Se guardan tramos y no percentiles para poder juntar ventanas sin perder exactitud. Un reinicio pierde a lo sumo los últimos 10 minutos.
- **El clic (#368):** el tablero mide cuánto pasa desde un clic hasta que muestra su resultado, que ningún request dice solo: la escritura y lo que se vuelve a leer después. Lo mide al comentar, en una acción, en una decisión, al mandar una revisión y en Archivos (`lib/click-timing.ts`), y lo manda a `POST /api/timings`. Se suma al resumen como una ruta más: `CLIC comentar`, `CLIC accion`, `CLIC decision`, `CLIC review`, `CLIC archivos`.
- **El tick:** `tick_complete` (y `event_complete`) suma `steps` (cuánto tardó cada paso: `assign`, `sweeps`, `auto-merge`, `deploys`, `nightly`), `discoveryMs`, `jobsMs`, `githubMs`, `githubCalls` y `githubOps` (el tiempo y las llamadas de cada operación).
- **`pnpm timings [días]`** (`scripts/timings.ts`, la cuenta en `platform/timing-report.ts`) arma la tabla: por ruta, la cantidad, el promedio, los percentiles por tramo, el máximo y GitHub por request, con sus tres operaciones más pesadas; por repo, los ticks con su p50, p90 y máximo, la mediana de cada paso y GitHub por operación (el promedio por tick de su tiempo y sus llamadas, las 15 más pesadas). Lee también los `tick_complete` de antes de esta medición, que solo traen el total.
- **El tick lento (#504):** `overBudget` (`platform/timing-report.ts`) toma los últimos `BUDGET_TICKS` (6) `tick_complete` sin agentes de cada repo y lo marca si su mediana pasa de `TICK_BUDGET` (15 s o 20 llamadas a GitHub); con menos de 6, no lo juzga. `readTickInfo` (`platform/agents/runs.ts`) lo calcula con el final de los logs de ayer y de hoy, y lo guarda mientras su tamaño y su fecha no cambien. El snapshot lo manda en `runner.tick.slow`, solo con los repos que la persona ve: la barra de estado dice _tick lento_ y _Runner_ lo detalla. `pnpm timings` lo marca con ⚠.
- **Lo que se manda, comprimido (#504, `platform/http/compress.ts`):** por la tailnet nada delante del tablero comprime (`tailscale serve` pasa todo como está). Las respuestas JSON del tablero de más de 1 KB (`answer`, en `apps/api/http/hono.ts`) salen con brotli rápido (calidad 4) o gzip, según el `Accept-Encoding`, en los hilos de zlib. Los archivos de la web (`serveStatic`), con la mejor compresión, una vez por versión y codificación, y quedan en memoria. Los streams en vivo y lo que no es texto van como están. La API del portal la comprime Cloudflare.
- **El JS y el CSS, en la caché del navegador:** `index.html` los nombra con el hash de su contenido (`?v=`, `withVersions`). Pedidos con su versión vigente, van `immutable` por un año: un build nuevo es otra URL. Lo que Vite ya nombra por su hash (`assets/<nombre>-<hash>.js`: el JS del tablero, sus páginas y el del portal) queda como está, sin `?v=`, porque las páginas del tablero importan su JS por esa misma URL, y con otra el navegador lo cargaría dos veces. También va `immutable`. Con otra versión, o sin ella, y el HTML, `no-cache` como antes.
- **`pnpm perf`** (`scripts/perf.ts`) mide el tablero en el navegador, con Playwright, contra una instalación que corre: del clic al resultado en la página, y las tareas de más de 50 ms del navegador. Cada corrida usa un navegador nuevo, sin caché; `--cpu` frena la CPU y `--bundle` pesa el build. Con `--fixed` mide el build contra una API inventada (`scripts/perf-fixed.ts`, con `page.route`), sin instalación ni GitHub, y con `--budget` falla si no cumple los objetivos (`BUDGETS`): es lo que corre el CI. Los objetivos y la línea base, en [`PERFORMANCE.md`](PERFORMANCE.md) (#504).

**Leer una vez por corrida (#370).** Cada corrida del tick para un repo (`tickOneRepo`, también la de un evento) corre dentro de `withGithubMemo` (`platform/github/run-memo.ts`). Ahí, los listados de PRs abiertos que cada paso hacía por su cuenta (`listAllOpenRoninPrs`, dos veces; `listOpenPrHeads`, `listOpenPrsForAutoMerge`, `listAllOpenExternalPrs` y `listOpenPrsByHeadPrefix`) comparten una sola lectura, `readOpenPrs`, con la unión de sus campos, y cada uno filtra lo suyo como antes. Fuera de una corrida (el tablero), cada uno sigue pidiendo solo sus campos.

La lectura compartida no queda vieja por lo que la corrida misma escribe: cualquier escritura a GitHub la vacía (`ghWrites`: todo `gh pr`/`gh issue` salvo `list`, `view`, `status`, `checks` y `diff`; `gh api` con un método distinto de GET o con campos; una mutación de GraphQL). La excepción es `gh label create`, que no cambia ningún PR y que `ensureLabel` corre en cada tick. Tampoco dura más de 2 minutos, porque los trabajos de una corrida pueden seguir por varios.

El cuerpo y las etiquetas de un issue (`getIssueBody`, `getIssueLabels`) también se leen una vez por issue en la corrida: los pasos de un issue en curso los releían cada uno (sus slices, sus PRs, lo que queda). El listado de los issues en curso (`issuesByLabel`) ya los trae, así que los deja en el memo (`remember`), y la primera lectura tampoco va a GitHub. Las etiquetas, solo si vinieron todas (`labels(first: 50)`). Como el resto del memo, una escritura lo vacía: después de `setIssueBody` el cuerpo se vuelve a leer.

**`gh api` sin un proceso por llamada (#370).** Cada `gh` arrancaba un proceso y abría su propia conexión: ~250–300 ms antes de que GitHub contestara nada. Ahora `ghApi` manda la misma llamada con `fetch` (`platform/github/gh-api.ts`), con una conexión abierta a `api.github.com` para todo el proceso. `apiRequestOf` traduce los argumentos como lo hace `gh`:

- el método, que es GET sin campos y POST con ellos, salvo `-X`;
- `-f` y `-F`, con `-F` tipado (`true`, números…), y la sintaxis `clave[]` para las listas;
- los campos de un GET, que van en la URL;
- `--input` y `-H`;
- en GraphQL, la consulta y el resto como variables.

Los errores se escriben como los de `gh` («Not Found (HTTP 404)», «GraphQL: …»), así que un 404 sigue queriendo decir «no existe», y `isTransientGhError` reconoce los transitorios (5xx, `ECONNRESET`…). Lo que no entiende (`--jq`, `--paginate`, un campo leído de un archivo) sigue por `gh`. En este archivo no queda nada así: las lecturas por páginas usan `ghApiPages`, que sigue el `Link` de cada página, y cada página cuenta como una llamada en las métricas. `gh pr`, `gh issue`, `gh run` y `gh release` siguen siendo procesos.

### 22. Instalación con Docker Compose (#235, etapa 5)

Una instalación es `compose.yml` con estos servicios: `ronin` y `runner` (la imagen del `Dockerfile`), `postgres`, `net` (la red compartida), `procs` (los procesos compartidos), `tailscale` y `tailscale-previews` (los sidecars) y `docker` (un Docker propio, DinD con TLS). El detalle y el porqué, en [`ARCHITECTURE.md`](ARCHITECTURE.md) («Docker»); cómo se usa, en el sitio: [Instalar con Docker](https://oskr814.github.io/ronin/operar/docker/) y [Respaldar y recuperar](https://oskr814.github.io/ronin/operar/respaldos/).

- **Una sola red para todos:** `tailscale`, `ronin`, `runner` y `docker` comparten la red de `net`, que no se reinicia nunca: si fuera la de `tailscale`, un reinicio suyo (al arrancar sin conexión, tras un corte de luz) dejaría a los demás sin red. El tablero sigue en `127.0.0.1`, los puertos de las previews también, y `tailscale serve` (el CLI en la imagen, el daemon en el sidecar, por su socket) los publica como en una instalación a mano. Nada del código de las previews cambia.
- **Las apps de prueba nunca tocan el Docker del host:** `DOCKER_HOST` apunta al servicio `docker`, y los worktrees están en un volumen montado en la misma ruta (`/repos`) en los dos.
- **Las rutas de datos son de `compose.yml`,** en el volumen `ronin-files` (`/data`), y pisan las del `.env`: un `.env` de una instalación a mano sirve tal cual; las rutas de cada repo (checkout y cuenta de Claude) pasan a `/repos/…` y `/claude/…`, en Ajustes.
- **`ronin init`** (`apps/cli/init.ts`) pide lo que le falta al `.env`, genera los secretos y migra la base; se puede volver a correr. Ya no suma repos (#662): se suman en Ajustes → Workspaces, y el modo personal tampoco los recibe por `RONIN_PERSONAL_REPOS`.
- **La base es obligatoria** (#662): sin `DATABASE_URL` no arranca ni la API, ni el runner, ni el entrypoint. Al arrancar, la API arma las conexiones de la instalación (su GitHub y una por cuenta de Claude, `domains/model/installation.ts`), para que el primer workspace, que se crea a mano, las tome. **`scripts/backup.sh` y `scripts/restore.sh`** respaldan y restauran la base y `ronin-files`, con 7 diarios y 4 semanales.
- **Al arrancar,** `docker/entrypoint.sh` configura git y `gh` con el token de ronin, clona los repos que falten y publica el tablero. Recrear el contenedor corta los trabajos que corrían (sin el `KillMode=process` de systemd): quedan `lost` y el tick siguiente concilia.

### 23. Lo que se pide desde ronin no pasa por GitHub (#446)

Lo que se pedía desde el tablero era un comentario en GitHub a nombre de la persona: su webhook, el trabajo que relee los comentarios y encuentra el comando, y la respuesta en otro comentario. Los PRs se llenaban de comentarios y cada pedido daba una vuelta por GitHub (unos 5 s del comentario al trabajo, medido en `/preview`). Ahora lo pedido desde ronin se queda en ronin; GitHub es para leer y para lo que es del código (commits, el PR, la review). Lo que se escribe en GitHub sigue igual, y ronin lo responde ahí.

- **Un pedido es una fila de `commands`** (`platform/commands/store.ts`): el ítem (repo y número), el tipo, los argumentos, quién y cuándo, el estado (`queued` → `running` → `done`/`failed`), las respuestas de ronin (`messages`) y la corrida. La acción del tablero la guarda y lanza su worker con el id (`items/actions/ask.ts`, `askRonin`); el worker responde con `noteCommand` en vez de comentar y la cierra al terminar.
- **Pedido dos veces:** una clave por PR (`preview:<repo>#<n>`, un índice único parcial sobre los que esperan o corren) le devuelve al segundo el primero, con quién lo pidió.
- **Las respuestas siguen al pedido:** una preview pedida desde el tablero guarda `origin: 'tablero'` en su estado, y sus actualizaciones por un push quedan en un comando de ronin (`preview-update`) en vez de un comentario en el PR.
- **En vivo, para todos** (`platform/events/bus.ts`): quien cambia un comando lo avisa con `NOTIFY ronin_events` (la API o un worker del runner), y la API, que hace `LISTEN` con una conexión propia, se lo pasa a cada tablero abierto por `GET /api/events` (SSE), filtrado por los repos que ve la sesión. El evento solo nombra qué cambió; la página relee el ítem abierto (sus corridas y comandos) y, si el comando terminó, el snapshot. Si se corta, al volver relee lo abierto: no hay reenvío de lo perdido.
- **En el ítem** (`pages/item/Commands.tsx`): el pedido en curso, a la derecha de las pestañas, aparece al hacer clic, antes de que el servidor conteste; todos, con sus respuestas, en el historial del ítem, junto a su corrida (#518). Los de una preview, también en su pestaña.
- **Las fichas** (`knowledge/decisions.ts`, tabla `finding_decisions`): aprobar y rechazar quedan en ronin, una decisión por ficha, de quien la tomó, con el motivo, y se puede cambiar o deshacer hasta que se escriben. `GET …/exploration` las trae en `decisiones` y `POST …/exploration/decision` las cambia; avisan con un evento `ficha`. Al finalizar (`approve.ts`, `approveAndMerge`) las rechazadas se escriben primero, igual que un rechazo por comentario (estado, motivo, `knowledge.md`, cerrar su issue), en el mismo commit que aprueba el resto, y quedan `applied`. Pedir cambios, un issue aparte, una pregunta o desarrollar ya siguen siendo comentarios en la ficha. Las marcas _Para aprobar_ que un navegador guardaba antes se le pasan a ronin la primera vez.
- **Ajustar y responder** (`items/decision.ts`): el ajuste en palabras y las respuestas a las preguntas de un PR de ronin son comandos `adjust` y `answer`, y la API despierta el trabajo del PR y su issue en ese momento (`wake`, un job como el de un webhook). El flujo que atiende menciones los recibe como una más (`platform/commands/mentions.ts`, kind `command`), los toma antes de correr el agente (`queued` → `running`, uno solo lo consigue) y los cierra al terminar; si la corrida falla, vuelven a esperar con el motivo. El agente responde con `pr.reply` con su id, y el ejecutor de acciones lo guarda en el comando, no en GitHub. El prompt suma lo pedido antes desde el tablero y lo que ronin respondió (`tableroConversation`), porque eso no está en la conversación de GitHub. Con comentarios de línea de Archivos, o en un spec, sigue siendo una review o una mención en GitHub. La descripción de los PRs nuevos lleva el enlace al ítem en el tablero (`DASHBOARD_URL`).
- **El resto de las acciones** (fase 4): resolver conflictos (su worker responde con `platform/commands/answer.ts`), auto-merge (el label y la respuesta, en la API; también el que pide **Aprobar**), destrabar (la respuesta queda en ronin y el issue vuelve a `in-progress` y se despierta), spike, spec y explorar (comandos que el flujo de órdenes de issue lee como si estuvieran escritos en el issue, `tableroIssueCommands`, y responde con `replyToAsker`), y lo que se pide sobre una ficha o el comentario general de un PR de exploración (`ficha`, `explore-general`: comentarios más para `processExplorationPr`, que los toma, los responde en el comando y los devuelve a esperar si el agente falla). Cualquier agente que trabaje un issue o un PR recibe lo pedido antes desde el tablero y lo respondido (`agent-task.ts`, `tableroContext`). Asignar y cerrar siguen en GitHub: son su estado.
- **Por fases:** el preview es el primero. Siguen las fichas (decisiones compartidas, escritas juntas al finalizar), ajustar desde la barra de decisión con el contexto de los dos lados para el agente, y el resto de las acciones; asignar y cerrar siguen en GitHub porque son su estado.

### 24. Autonomía ganada (#739)

ronin se hace cargo, sin revisión humana, de lo que ya demostró hacer bien, y toma trabajo más grande a medida que se lo gana. Va por partes; cada una suma aquí lo suyo.

- **Lineamientos** (`platform/agents/guidelines.ts`): son los archivos estándar del repositorio del producto, `AGENTS.md` (cómo se trabaja), `DESIGN.md` (la UI) y `ARCHITECTURE.md` (la estructura y las zonas), más `CLAUDE.md`. No hay una carpeta propia de ronin: así sirven también a otra herramienta. Las corridas que proponen o cambian código (el portal, el plan, las slices, los arreglos, el spec) y las reviews reciben la lista, la raíz primero y después la carpeta de la app (`appPath`, de `ronin.app.json`), sin el texto: el agente lee los de las carpetas que toca. Se listan como los ve git en el commit del checkout; en un PR que abrió otro, desde la rama base, porque su head puede traer lineamientos propios. La review los cuenta como criterio: incumplir uno es un hallazgo.
- **Lo que ya se decidió** (`portal/precedents.ts`): al leer un pedido, ronin recibe los pedidos de la misma app que el equipo rechazó, con el motivo, o resolvió, los 40 más nuevos. Los que hizo ronin ya están en la bitácora. No hay una tabla aparte: salen de los pedidos, que ya guardan su decisión. Cerrar como no planeado el issue de un pedido abierto (**Cerrar el issue**, **Descartar**) pide el motivo (`items/actions/view.ts`, `askReasonForRequest`): un rechazo sin motivo no le enseña nada a ronin. En la prueba con el historial, un tercio de los rechazos no tenía motivo y otro tercio eran duplicados o pedidos ya resueltos.
- **Hacerlo de otra forma** (`portal/dev-decision.ts`, decisión `redirect`): además de tomar o rechazar, el dev escribe un enfoque técnico. El pedido vuelve a `thinking`, guarda el enfoque en `redirects` (con cuántas rondas llevaba, para que el enfoque nuevo empiece sus propios ajustes, `roundsSinceRedirect`), y `read-request` rehace la propuesta con el último enfoque (`teamApproach`) como mandato. La persona ve la propuesta nueva con la explicación y aprueba; un dev vuelve a decidir después. Los pedidos redirigidos son precedentes de la app, con su enfoque.
- **La propuesta técnica y el alcance** (`platform/agents/scope.ts`): `read-request` devuelve, junto a la propuesta para la persona, su lado técnico (`technical`, con claves en inglés): los archivos que tocaría, si crea una pantalla, una ruta o un endpoint, si toca el esquema, las dependencias o las integraciones, el enfoque, si la regla está definida y si lo encontró. El agente no elige una etiqueta: `scopeOf` aplica reglas fijas con las zonas del checkout. Una zona del equipo, o no encontrarlo, da A4. El esquema, una dependencia, una integración o una zona de cuidado dan A3. Algo nuevo, una zona compartida o más de 10 archivos de código dan A2. El resto es A1. Los tests, las stories, los assets y los lockfiles no cuentan. Una regla sin definir no lleva al equipo, lleva a entrevistar. El pedido guarda la última (`technical`, con su estimación) y el dev la ve en la tarjeta de decisión. Por ahora solo se mide, en sombra: no cambia el camino. La prueba con el historial mostró que la estimación es optimista, porque el agente elige la solución mínima. Por eso decide el diff (parte 5), y la propuesta técnica queda para compararla con él.
- **La propuesta técnica de cualquier work** (#839; acción `work.propose`, `develop/autonomy/propose.ts`): un work delegado desde el tablero o el tracker, o que viene de un spec, no pasa por `read-request`. La deja la corrida que lo empieza: el plan de un spec, para el trabajo entero, y `fix-issue`, antes de tocar el código. La acción se rechaza si el checkout ya tiene cambios o un commit desde el inicio, porque una propuesta escrita después solo describiría el código. `estimateWork` le da el alcance con las mismas reglas y las zonas de la rama base, y la aplicación donde caen la mayoría de sus archivos. El work la guarda en sus opciones (`options.technical`, la última) con un evento `work.proposed`. Las slices siguientes no la escriben: comparan su diff con la del plan.
- **El alcance real y el desvío** (`domains/develop/autonomy/outcomes.ts`, tabla `work_outcomes`): al mergearse un cambio de ronin se anota su resultado: el de una slice cuando su work la ve mergeada (`syncMergedSlices`), la mergee quien la mergee, con la propuesta técnica del work si la tiene; el de un pedido, cuando su seguimiento ve el pull request mergeado. Es el alcance del diff, con las mismas reglas y las zonas de la rama base: la carpeta de una migración o un `.sql` es esquema, un manifiesto es una dependencia, y una página, un controlador o un archivo de rutas nuevos son algo nuevo. Se guardan también el alcance estimado, si lo había, y el desvío: los archivos de código y las zonas que el diff tocó y la propuesta técnica no nombraba. Hay una fila por pull request; la del pedido reemplaza la del merge. Métricas → Autonomía (`develop/autonomy/view.ts`, `GET /api/metrics/autonomy`) lo muestra por aplicación: cuántos de cada alcance, la matriz de estimado contra real, la subestimación y el desvío.
- **Niveles de revisión por alcance** (`domains/develop/autonomy/levels.ts`, tabla `autonomy_levels`; `portal/autonomy.ts`; `develop/autonomy/gate.ts`): cada aplicación y alcance tiene un nivel, que empieza en revisión. Los niveles son revisión, sombra, tácita y libre. Los techos son fijos: A3 llega a tácita y A4 se queda en revisión. Lo sube una persona desde Ajustes → Workspaces → Autonomía (`develop/autonomy/settings.ts`, `/api/settings/workspaces/<slug>/autonomy`), con su entrada en el Registro; Métricas → Autonomía solo muestra los datos, con los casos que fallan y un enlace a cada pedido o cambio (`develop/autonomy/readiness.ts`), con los pedidos que guarda el modelo (#839). Lo baja ronin un paso cuando alguien pide cambios en un pull request que iba solo. Cuando la persona aprueba un pedido menor, `autonomyOnApproval` lee el nivel del alcance estimado. En sombra anota `shadow` (y `devDecide`, si el dev coincidió). Si la propuesta dejó puntos de «Antes de aprobar» (`team.decide`), ronin no lo habría hecho solo: en sombra anota que lo dejaría al equipo (con `points`: si el dev lo aprueba sin nota, coincide, haya respondido los puntos o no) y en tácita o libre queda para un dev. En tácita o libre, ronin decide `review` como `ronin` y no manda el correo de «para decidir». Su work queda con ese nivel (`options.autonomy`, #838), y con el pull request abierto lo lleva la autonomía de los cambios (el punto siguiente): los controles sobre el diff de su head (el alcance no pasa del estimado, no hay desvío y el nivel vale para el alcance); si fallan, vuelve a la revisión de un dev, una vez por head; si pasan, libre aprueba dentro de ronin (#658) y tácita espera primero la ventana de su aplicación y alcance (`tacit_hours`, de 1 a 168 h, 24 sin valor; `tacitWindowOf`), que se fija al empezar a esperar y se cambia en Ajustes junto al nivel (`POST … { tacitHours }`, con su entrada en el Registro); el auto-merge hace el resto. Un pedido que decidió un dev queda en `review`: su PR no va solo, aunque el nivel del alcance suba después. «Listo para subir» (`readinessOf`) pide 15 casos propios, 9 de cada 10 limpios y, desde la sombra, 15 decisiones con 9 de cada 10 coincidencias. Los archivos generados (`<Proyecto>/<Proyecto>.xml`) y los specs de `docs/ronin/` no cuentan para el alcance ni el desvío, también en los casos ya guardados. Falta: los errores reportados, y bajar el nivel ante un revert o un error del portal ligado al cambio.
- **La autonomía de cada cambio de un work** (#839; `develop/autonomy/changes.ts`, tabla `change_autonomy`): con la propuesta técnica del work (`options.technical`) y su aplicación, `planIssue` lleva cada pull request abierto del trabajo por `changeAutonomyStep` en cada pasada, después de registrar las slices (`followAutonomy`). El nivel se lee la primera vez y queda el del cambio; un work con el nivel fijado por quien lo decidió (`options.autonomy`, el de un pedido del portal) va con ese. En revisión, o sin aplicación, no hace nada. En sombra, cada head nuevo pasa por los controles al nivel tácito (`would_release`), y la primera review que aprueba o pide cambios, o el merge sin review (`settleShadowOnMerge`, desde `syncMergedSlices`), dice si coincidió (`agreed`); `changeShadows` suma esos casos a los de los pedidos en `readinessByRepo`. En tácita o libre: controles una vez por head, la ventana desde que pasan la primera vez (`until`), y la aprobación dentro de ronin (`recordOwnApproval`) que el auto-merge cuenta en ese head. Alguien que pide cambios lo frena (`stopped_at`) y baja el nivel un paso. ronin comenta en el pull request cuando queda para revisión, cuando empieza la ventana y cuando lo frenan.
- **Skills visibles y con indicaciones** (`platform/agents/skills.ts`, tabla `skill_instructions`; `workspaces/skills.ts`; `pages/settings/Skills.tsx`): `TASK_SKILL` dice qué skill nombra cada tipo de tarea (un test exige que todas tengan una), y Ajustes las muestra por flujo, con su texto, que no se edita. Cada workspace suma indicaciones a una skill o a todas las corridas (`*`). Cada cambio es una fila nueva con la versión siguiente, así que la tabla es el historial; un texto vacío las quita. `runPrepared` agrega las del workspace del repositorio (`workspaceOf`) al prompt, como datos de su equipo que mandan sobre la skill, y la corrida guarda en su contexto qué versiones usó (`instructions`). No hay skills nuevas por workspace: sumar a las que hay alcanza, y evita tener cien que mantener.
- **Modelos por nivel** (`platform/config/tiers.ts`): cada tipo de tarea es rápido, normal o profundo (`TASK_TIER`; lo que no está, profundo). El workspace elige el modelo y el esfuerzo de cada nivel. El profundo es el `model`/`effort` que ya tenía; el rápido y el normal van en `agent.tiers`, y `withWorkspaceAgent` los pasa al repositorio. `agentModelFor` busca, en este orden: lo del repositorio por tarea, Ajustes por tarea (lo avanzado), el nivel del workspace, el valor de la tarea en el código, el del nivel (rápido: sonnet con esfuerzo bajo) y el de por defecto (`opus`, `high`). Antes, el modelo del workspace estaba al final y perdía contra los valores por tarea del código: elegir un modelo para el workspace no cambiaba `preview-data-delta`, por ejemplo.
- **La revisión periódica** (`domains/develop/autonomy/improve.ts`, job `improve`, skill `improve`, tabla `improvement_proposals`): el planificador encola una por repositorio los lunes desde las 12:00 UTC, una vez por semana (`improveDue`). `evidenceOf` junta los casos de la semana: las decisiones del equipo sobre los pedidos, como los guarda el modelo (#839) (rechazos con su motivo, enfoques de «otra forma», lo que volvió a revisión o alguien frenó) y los resultados que pasaron del alcance estimado o de la propuesta. Con menos de tres casos no corre. El agente lee el checkout de la base, sellado, y propone hasta diez mejoras de tres clases, cada una con por qué y sus casos. Un lineamiento se aplica como un issue en el repositorio del producto, que es privado y puede llevar los casos. Una indicación pasa a ser la versión siguiente de las de esa skill. Un cambio a ronin se escribe sin datos del producto y se aplica a mano. Nada cambia sin una persona.
- **Zonas** (`platform/agents/zones.ts`): una sección `## Zonas` de cualquier `ARCHITECTURE.md`, con tres niveles (`### Del equipo`, `### De cuidado`, `### Compartidas`) y un glob por ítem, relativo a la carpeta del archivo. El alcance de un cambio lo deciden reglas sobre los archivos que toca, no un agente interpretando qué es sensible: en la prueba con el historial, sin una lista el agente marcaba de más 18 de 32 pedidos, y con la lista, 1.

## Estado actual

- [x] Definir el esqueleto del supervisor (script + estructura de tick) — ver §3.1 y `src/`
- [x] Definir el template del issue de tracking (checklist de slices) — ver [`templates/tracking-issue.md`](../templates/tracking-issue.md) y §2.1
- [x] Definir el criterio exacto de "bloqueo" que dispara notificación — ver [`docs/BLOCKING.md`](BLOCKING.md)
- [x] Prototipo de la app de notificación por email — ver `src/platform/notify/notifier.ts`
- [x] `agent-task.ts`: invocación de `claude -p` en un worktree aislado (ciclo de vida básico, prompts por tipo de tarea, en inglés — ver §8) — ver `src/platform/git/worktree.ts`, `src/platform/integrations/claude/`, `src/platform/agents/agent-task.ts`, el `prompts.ts` de cada feature y §7.1
- [x] Estado persistente entre ticks: índice de slice actual (`src/domains/develop/slices/checklist.ts`, parseado del propio checklist del issue) y contador de reintentos por PR (`ronin:attempts-N`, labels en `src/platform/github/labels.ts`) — ver §3.1
- [x] Claim entre múltiples supervisores concurrentes — ver `src/platform/state/claim.ts` y §9
- [x] Descubrimiento por asignación manual vía PR (reemplaza el escaneo de frontmatter local) — ver §1, resuelve de paso el gap de descubrimiento duplicado que tenía la versión anterior de §9
- [x] Recurrencia vía cron (no tmux) — `scripts/setup-cron.sh`, con `flock` para que un host nunca corra dos ticks solapados
- [x] Límite de uso de Claude como estado transitorio, no como bloqueo — `AgentQuotaError` (§3)
- [x] Limpieza de worktrees cuando su PR ya no está abierto — `sweepOrphanedWorktrees` (§3.1)
- [x] Reacción por evento: un handler por evento de GitHub, el tick como conciliación — `apps/api/webhooks/handler.ts`, `platform/locks/locks.ts` (§14)
- [x] Tablero web en la tailnet, con login propio (#617), la ficha de cada ítem, acciones y la revisión de PRs (§15.14) — `server/`, `web/`, `platform/agents/run-record.ts`, `platform/claude/claude-usage.ts` (§15)
- [x] Despliegues desde el tablero: releases con todo lo mergeado o solo los PRs elegidos (cherry-pick probado), el seguimiento de su workflow y el aviso a los pedidos que llevan — `deploy/`, `domains/deploys/board.ts` (§18)
- [x] Reuniones: las notas que se suben al tablero, la lectura de ronin y la creación de lo aprobado en GitHub y Linear — `domains/meetings/` (§17)
- [x] Portal de pedidos en su propia URL pública: cuentas con email y contraseña, conversación con imágenes, prototipo, PR con `ronin:auto-merge` o issue para el equipo, y correos — `portal/`, `apps/portal/` (§16)
- [x] ~~Evidencia visual de e2e en el PR~~ — eliminado (el `src/evidence.ts` de entonces; el `evidence-store.ts` actual es el de la exploración, §11.5); no reemplazaba la supervisión humana y la calidad no era suficiente — ver [issue #4](https://github.com/Oskr814/ronin/issues/4)

**Pendiente, fuera de este scaffold:**

- Nunca se probó en vivo contra un PR real con specs de e2e afectados (el dry run de §10 usó un spec sin ningún componente de UI)
- Exploración y propuestas de mejora (§11): implementadas las etapas 1 a 5 (`app:up` y smoke, memoria, inventario y selección, exploración con navegadores y evaluador, PR de exploración rodante, ventana nocturna y `/spec`). Pendiente: calibrar la calidad de las propuestas con varias corridas a mano antes de activar la exploración nocturna (`explore` en la configuración del repo)

- Slugs de slice legibles: hoy el branch de `implement-slice` usa el índice crudo (`slice-1`, `slice-2`); una vez que se valore la legibilidad de branches/PRs, debería derivar el slug del título real de la slice
