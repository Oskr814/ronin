# Arquitectura de ronin

Este documento describe la arquitectura hacia la que va ronin y cómo llegar a ella sin cortar el servicio. Es la etapa 0 de [#235](https://github.com/Oskr814/ronin/issues/235). [`DESIGN.md`](DESIGN.md) sigue contando cada feature y por qué está hecho así; este documento cuenta cómo se arma el sistema que los corre.

Cuando una etapa de #235 se mergea, lo que cambió se pasa a `DESIGN.md` y la sección de acá dice que ya está hecho.

## Principios que se mantienen

- **ronin es la máquina de estados del trabajo, y las integraciones la reflejan** ([`INTEGRATIONS.md`](INTEGRATIONS.md), #501). Reemplaza a «GitHub es la máquina de estados»: el estado de un trabajo, sus tareas, las órdenes y los bloqueos son de ronin, y Linear, JIRA o GitHub muestran un reflejo. La base pasa a ser irremplazable, así que los respaldos son obligatorios: programados, probados y, con servidor, fuera de la máquina. **Hasta que se implemente** (por fases, ver #506), el sistema sigue funcionando como cuenta [`DESIGN.md`](DESIGN.md) §1–§3: el progreso vive en los labels, los PRs y los checks de GitHub.
- **Una sesión de Claude nueva por unidad de trabajo,** en su propio worktree, que termina. Nada cambia en cómo corre un agente.
- **Autonomía en el cómo, no en el merge.** El gate de aprobación sigue en `mergePullRequest`.
- **Cambios chicos.** Cada etapa se mergea en PRs que se revisan en minutos, y cada una deja ronin funcionando.

## Cómo está hoy

**Procesos**, todos en una sola máquina:

| Proceso | Qué hace | Cómo arranca |
|---|---|---|
| Tick | Concilia todos los flujos de todos los repos (DESIGN §3, §14) | cron cada 30 min, con `flock` y la marca `.tick.pending` |
| Servidor | Webhooks, portal y tablero: dos listeners, uno público y uno en la tailnet (§15.2) | unidad de systemd del usuario |
| Handler por evento | Corre los flujos del scope de un webhook (§14) | lo lanza el servidor, un proceso por evento |
| Workers | Previews, prototipos, conflictos, exploración, portal y reuniones | `launchWorker`, procesos sueltos con su pid en un lock |
| Agentes | `claude -p`, uno por tarea | `runAgentTask`, dentro de cualquiera de los anteriores |
| Apps de prueba | Previews, prototipos y reproducciones | `docker compose` contra el Docker del host |

**Datos**, todos en archivos:

| Qué | Dónde | Cómo se coordina |
|---|---|---|
| Cuentas, pedidos y eventos del portal; sus imágenes | `PORTAL_DATA_DIR` (un `request.json` por pedido) | `withJson`: lock de archivo y escritura atómica |
| Reuniones | `MEETINGS_DATA_DIR` | ídem |
| Despliegues | `DEPLOYS_DATA_DIR` | ídem |
| Ajustes | `SETTINGS_DATA_DIR` (Postgres con `DATABASE_URL` desde la etapa 2) | ídem |
| Métricas (lo que cuentan las integraciones, #839) | `metrics_items` en Postgres | la base |
| Catálogo de seeds | `SEED_CATALOG_DATA_DIR` | ídem |
| Bitácora de cada app | `KNOWLEDGE_DATA_DIR` (un `bitacora.json` por repo y app) | ídem |
| Corridas de agentes | `logs/runs/<día>/<corrida>.jsonl` | un archivo por corrida; el tablero los recorre |
| Uso de cada cuenta de Claude | `logs/usage/` | se reescribe en cada corrida, con historial aparte |
| Estado local (claims, comentarios procesados, firmas de fallas, bloqueos…) | `.ronin-state.json` | lock de archivo y escritura atómica |
| Locks de recursos (`issue-N`, `pr-N`…) y de workers | `<worktreeBasePath>/.locks/` | archivo con el pid; se toma si el proceso murió |
| Cupos por repo y por tipo | `.ronin-slots/` | ídem |
| Lo que espera un cupo (la cola del tablero) | `.ronin-slots/waiting/` | una marca por job, con su pid |
| Repos atendidos | `repos.json` | editado a mano o desde Ajustes → Repos |

**Código:** unas 36 mil líneas de TypeScript y JS, con 130 archivos de tests y casi sin dependencias.
- **Servidor:** `node:http`, con las rutas resueltas en cada archivo de `src/server/api/`.
- **Tablero:** un solo `src/apps/dashboard/public/app.js` de unas 6.400 líneas, JS plano sin build, con estado global y HTML armado como texto. El portal (`src/apps/portal/`) sigue el mismo patrón.

**Instalación:** a mano. Node y pnpm, `.env`, `repos.json`, el cron (`scripts/setup-cron.sh`), la unidad de systemd (`pnpm server:setup`), `tailscale serve`, un `claude login` por cuenta y `gh`. Recuperar ronin en otra máquina es repetir todo eso.

**Lo que cuesta hoy:**
- **Coordinar por archivos:** cada store tiene su lock, cada lock su pid, y leer "todos los pedidos" es abrir un archivo por pedido.
- **El tablero es un archivo enorme** sin tipos ni componentes: un cambio en la API no rompe nada hasta que alguien abre la página.
- **Las apps de prueba** corren contra el Docker del host.
- **Instalar o recuperar ronin** lleva muchos pasos.

## Hacia dónde va

```
                 GitHub (webhooks) · portal público · tablero (tailnet)
                                     │
        ┌────────────────────────────▼─────────────────────────────┐
        │                          ronin                           │
        │                                                          │
        │   API (Hono)          Planificador         Cola de       │
        │   tablero · portal ─► (lo que hoy hace ─►  trabajos      │
        │   webhooks            el tick)             (leases)      │
        │                                               │          │
        │   Postgres ◄── repositorios ◄── servicios     │          │
        │   archivos (imágenes, transcripciones)        ▼          │
        │                                         Runner local     │
        │   cuentas de Claude ◄── claude -p ◄──── (Host local:     │
        │                                          git, docker,    │
        │                                          tests, browser) │
        └──────────────────────────────────────────────────────────┘
                   Docker: ronin · Postgres · Tailscale · Docker propio
```

- **Un solo servicio de larga vida.** El planificador corre dentro de ronin, sin cron.
  - Los webhooks y la conciliación periódica crean trabajos.
  - El runner local los toma y los ejecuta en procesos hijos, como hoy.
- **Postgres** para los datos de ronin.
- **Archivos en un volumen** para lo que es binario o muy grande.
- **Toda ejecución sobre el código pasa por `Host`,** y la única implementación por ahora es la local.
- **La API tiene contratos tipados,** y el frontend se construye con Vite.
- **Todo eso se instala con Docker Compose.**

### Estructura del código

`src/` tiene tres capas y las apps, y las dependencias van en una sola dirección: **`apps` → `domains` → `platform`**. Un dominio nunca importa de `apps/`; `platform/` no importa de ningún dominio; las apps web solo usan los *tipos* de las rutas de los dominios.

```
src/
├── apps/              lo que se ejecuta o se sirve; arma, no decide
│   ├── api/           el servidor: main.ts, http/ (listeners, login, estáticos, Hono), routes.ts (monta los dominios), jobs/ (cola), tick/ (el reloj), webhooks/,
│   │                  dashboard/ (lo que lee el tablero: items/, follows/, runs.ts, events.ts con el SSE, y las rutas que lo cruzan con un dominio)
│   ├── dashboard/     el tablero, en React: src/shell/ (el marco), src/pages/<dominio>/, y public/ (index.html, app.css, fuentes)
│   ├── portal/        el portal de pedidos: src/pages/, src/components/
│   ├── runner/        lo que corre en otra máquina (#1340): se une al nodo central y le dice cómo está; sin base ni .env
│   └── live/          el chat sobre una preview (#752, #898), sin React: src/main.ts y public/loader.js
├── domains/           la lógica de ronin, una carpeta por dominio, con sus rutas (routes.ts), su lógica y su almacenamiento
│                      portal, meetings, deploys, explorations, metrics, workspaces, access, model, knowledge,
│                      review, develop, previews, runtime, runners
├── platform/          lo técnico que usan todos: config/, db/, github/, linear/, git/, claude/, agents/, state/, locks/, workers/, notify/,
│                      http/, store/, fs/, logger, timing, errors.ts
└── ui/                React compartido por el tablero y el portal: components/, api-client.ts, time.ts; y attention.ts,
                       sin imports, que también usa el servidor (lo que el chat del workspace ve como Hoy)
```

**Reglas:**
- **Cada cosa en un solo lugar.** Lo que dos dominios necesitan va a `platform/` (si es técnico) o a un dominio propio (si es de ronin: quién ve qué es `domains/access`); lo que dos apps web necesitan, a `ui/`. Nada se copia «como lo hace el otro».
- **Un dominio no sabe de HTTP salvo en su `routes.ts`**, que usa las piezas comunes de `platform/http/middleware.ts` (solo JSON, el cuerpo con su tope y su esquema, solo administradores, el repo del path, los errores) en vez de declararlas. Quién pregunta en el tablero (`Session`, `DashboardEnv`) es de `domains/access/http.ts`.
- **Las pruebas van junto a su archivo:** en `src/`, cada una al lado de lo que prueba (`x.ts` y `x.test.ts`); en un dominio, en una carpeta `__tests__/` dentro de la carpeta del código (`domains/access/accounts.ts` y `domains/portal/__tests__/accounts.test.ts`, #824), para que la carpeta muestre solo el código. Las que cruzan capas o dominios (el HTTP del tablero a través de la app entera, Postgres con otro dominio, los recorridos con Playwright), en `test/`, con la misma estructura que `src/` (`test/domains/meetings/routes.test.ts`).
- **Los tipos compartidos de un dominio van en su `types.ts`** (#824): los que usa más de un archivo del dominio o los que usa otro dominio o una app. Un tipo que usa un solo archivo se queda en él, y también los que salen de un valor (`typeof`, `z.infer`), junto a ese valor. `types.ts` lleva solo tipos e imports de tipos.
- **El `index.ts` de un dominio es su contrato** (#824): lista por nombre lo que los otros dominios y las apps pueden tomar de él, y de qué archivo (`export { listRequests } from './requests.js';`). Quien lo usa importa ese archivo, nunca el índice: un índice que reexporta todo carga el dominio entero en cada import y ata los dominios en ciclos. Para usar algo que no está en la lista, se suma ahí en el mismo cambio. Dentro del dominio, sus archivos se importan entre sí sin pasar por la lista.
- **Los imports lejanos van por alias:** `@apps/…`, `@domains/…`, `@platform/…` y `@ui/…` apuntan a cada raíz de `src/` (`import { config } from '@platform/config/config.js'`). Relativos quedan solo los cercanos: `./x.js`, o un `../x.js` que no sale de su raíz. Los alias se declaran en `paths` de los tsconfig (los leen TypeScript, tsx y Vite), a mano en `vitest.config.ts` (que también corre `test/`), y `scripts/dist-aliases.ts` los pasa a rutas relativas en `dist/` después de `tsc`, porque `tsc` los deja como están y node no los conoce.
- **La dirección se prueba:** `test/structure.test.ts` falla si `platform/` importa de un dominio o de una app, si un dominio importa de una app, si `ui/` importa algo del servidor, si una app web importa del servidor algo más que tipos, o si un import relativo sube `../../` o sale de su raíz, si un test de un dominio no está en `__tests__/`, si el `types.ts` de un dominio lleva algo más que tipos, si se toma de otro dominio algo que su `index.ts` no lista, si se importa un `index.ts` o si el índice lista algo que nadie usa.

- **El mapa de dominios de #825:** `test/graph/graph.ts` dice a qué dominio va cada archivo de `src/domains/` y qué dominios puede importar cada uno, sin ciclos. `test/graph/graph.test.ts` falla si aparece un import fuera del mapa: ya no queda ninguno.
- **Una carpeta que crece se parte en subcarpetas**, no en archivos más largos.
- **Un archivo, una cosa (#798):** un `.tsx` llega hasta 400 líneas y un `.ts` hasta 500. Lo que crece se parte en una carpeta con su mismo nombre. `test/style/size.test.ts` lo prueba en `src/`, sin los tests, `vendor/`, las migraciones y lo declarativo (`// size: keep`). Los archivos que ya se pasaban antes de la regla están en `test/style/size-baseline.json`: no pueden crecer, y salen de la lista al partirse.
- **Una página del tablero o del portal solo compone:** sus partes van junto a ella, en `pages/<dominio>/components/<Página>/`, un componente exportado por archivo. Lo que comparten las páginas de un dominio va en `pages/<dominio>/components/`; lo de varios dominios, en `src/apps/<app>/src/components/`; lo de las dos apps, en `ui/components/`. La lógica sin React va en `model.ts` o en un hook.

**Lo repetido y su pieza común** (relevado el 2026-10-21):

| Hoy, repetido | Pieza común |
|---|---|
| El almacén con dos backends (Postgres o archivos) escrito por cada módulo — reuniones, pedidos, cuentas, ajustes, despliegues —, con locks de números mágicos | `platform/store/`: `documentStore` (reuniones y pedidos: el documento numerado), `onStore` (Postgres o archivos, medido), `requireDb` y `STORE_LOCKS` (cada lock de Postgres con su nombre). **Hecho.** Cuentas, Ajustes y despliegues guardan cada uno una forma distinta (una lista, tres tablas, filas por repo y tag): usan `onStore` y su lock, sin una abstracción para un solo usuario. |
| Escribir JSON con tmp + rename y el lock de archivo, en `domains/portal/json-store.ts` y copias | `platform/fs/atomic-json.ts`: `readJson`, `withJson`, `writeJson` y `writeFileAtomic`, que reemplaza las cuatro copias (corridas de exploración, catálogo de seeds, uso de Claude, estado local). **Hecho.** |
| En cada `routes.ts`: solo JSON (415), solo administradores, `z.record(...)`, el tope del cuerpo, `owner/name`, «no lo ves: 404» | `platform/http/middleware.ts`: `onlyJson`, `jsonBody`, `body`, `anyObject`, `adminsOnly`, `repoParam`, `onError`. **Hecho.** El permiso (403) ya era uno solo, `refusal` en `domains/access/visible.ts`; cada «no existe: 404» se queda en su ruta, con el mensaje de su dominio. Los dominios ya no importan nada de `apps/`. |
| ~15 clases de error de dominio con su status, y la lista de cada `onError` | `platform/errors.ts`: `DomainError(message, { status, details })`; cada clase de un dominio la extiende y `onError` ya no lleva lista. **Hecho.** |
| `pidAlive` (6 copias), lanzar un worker y relanzar los que murieron, el arranque de cada worker | `platform/workers/`: `pidAlive`, `runWorker` y `withProductRepo`, `trackedWorker`, `worktreeLock`. **Hecho.** |
| Llamadas a la API de GitHub con sus headers y errores, en 5 archivos; `owner/name` partido a mano | `platform/github/rest.ts` (desde #970, `platform/integrations/github/rest.ts`): `githubFetch` (headers, timeout, medida) y `parseRepo()`. **Hecho.** Qué significa cada respuesta (un 401, un 404) sigue siendo de quien llama. |
| El cliente de la API, las fechas y los chips de estado en el tablero y el portal | `ui/api-client.ts` (`ApiError`, `jsonFetch`, `ok`), `ui/time.ts` y `ui/components/Chip.tsx`. **Hecho.** Las palabras de cada estado de un pedido no se repiten: el portal le habla a la persona («Espera tu respuesta») y el tablero al equipo («Espera a la persona»); el tipo lo dan las rutas. |

**Cómo se llega**, en PRs que solo mueven o solo unifican, nunca las dos cosas:
1. `apps/`: el servidor, la cola, el tick y las dos apps web. **Hecho.**
2. `domains/`: lo que estaba en `server/api/` y en las carpetas de dominio, con `access` como dominio propio. **Hecho.**
3. `platform/`: lo que estaba en `core/` y `db/`, por tema (`config/`, `github/`, `agents/`, `state/`…). **Hecho.** `platform/` ya no importa de ningún dominio: la marca del pie de ayuda de los PRs pasó a `platform/github/pr-body.ts` (desde #970, `platform/integrations/contract/change-body.ts`; `platform/github/` se borró en la etapa 3 de #970) y el registro de bloqueos, que escribe el notificador, a `platform/notify/block-log.ts` (que #839 borró: Métricas lee los bloqueos del modelo).
4. Una pieza común por PR, de la tabla de arriba, reemplazando todas sus copias.

### Datos: Postgres

**Qué va a la base:**

| Hoy | En la base |
|---|---|
| Ajustes | `settings` (clave, valor, quién y cuándo), `agent_levels` (el modelo de cada nivel de cada cuenta de un agente), `task_levels` (las excepciones de nivel de un workspace) |
| Repos atendidos (`repos.json`) | `repos` (y sus bloques `portal`, `deploy`, `agent`) |
| Despliegues | `deploys`, `deploy_picks` |
| Reuniones | `meetings`, `meeting_items` (las notas originales, como archivo) |
| Portal | `portal_users`, `portal_links`, `requests`, `request_messages`, `request_events`; las imágenes, como archivo |
| Uso de las cuentas de Claude | `claude_accounts`, `usage_measurements` |
| Corridas | `runs`: el resumen, con repo, tipo, issue, PR, pedido, cuenta, modelo, tokens, duración y resultado; la transcripción completa sigue como archivo |
| Estado local | `repo_state`: una fila por entrada (claims, comentarios procesados, firmas de fallas, bloqueos…), no un JSON |
| Locks, cupos, cola, workers | `jobs`, `resource_locks`, `slots` (ver la sección «Cola de trabajos») |

**Qué queda como archivo,** en el volumen `ronin-files`:
- las imágenes del portal;
- las transcripciones de corridas;
- las notas de reuniones;
- los diffs de prototipos;
- las capturas y evidencias antes de publicarse.

La base guarda la ruta y los metadatos.

**Qué no va:** nada que GitHub ya tenga. Los labels, el checklist de slices, los intentos y el claim siguen en GitHub. Los caches de GitHub (métricas) pueden ir a la base como caché, nunca como fuente de verdad.

**Cómo se accede:**
- **Kysely** sobre `pg`: consultas tipadas sin un ORM que esconda lo que hace.
- **Migraciones versionadas** en `src/platform/db/migrations/`, que corren al arrancar.
- **Un repositorio por módulo** (`domains/portal/store.ts`, `domains/deploys/store.ts`…) con la misma interfaz que hoy exponen los módulos. Los servicios no cambian de forma.

**Hecho:** la base (`src/platform/db/`: Kysely, migraciones en `src/platform/db/migrations/` que el servidor corre al arrancar, `compose.postgres.yml`, `compose.test.yml` y un Postgres en el CI) y los módulos **Ajustes** (`platform/config/settings-store.ts`) **Despliegues** (`domains/deploys/store.ts`) **Portal** (`domains/access/accounts.ts`, `domains/portal/requests.ts`: `portal_users` y `portal_requests`, con cada pedido como un documento en vez de `request_messages` y `request_events`) y **Reuniones** (`domains/meetings/meetings.ts`; cada una como un documento `jsonb`, en vez de `meeting_items`, porque se lee y se escribe entera). El **estado local**, el **índice de corridas** y la **cuota** pasan a la etapa 3: los tres viven dentro del tick y de los agentes (locks durante llamadas a GitHub, escrituras síncronas), y la cola rediseña justo los claims, los locks y el registro de trabajos. Mientras dura la etapa, `DATABASE_URL` la activa y sin ella todo sigue en archivos: cada módulo se despliega primero y se pasa después con su `pnpm db:import-<módulo>`. `config.ts` lee Ajustes con `await` al cargar, así que cada proceso abre su pool (chico, que no impide que el proceso termine).

**Migración, un módulo por vez:**
1. Se crea la tabla.
2. Un script importa los archivos.
3. El repositorio pasa a leer y escribir la base.
4. Los archivos viejos quedan un tiempo como respaldo.

**Tests:**
- Los de repositorios corren contra un Postgres real: un servicio en el CI y, en local, el que levanta `pnpm test` (`scripts/test.sh`, `compose.test.yml`). Desde #831, también los del código que lee la base (`useTestDb`).
- Los de servicios siguen con dobles en memoria.

### Cola de trabajos y planificador

**Un trabajo** (`jobs`) es una unidad que hoy corre el tick, un handler o un worker:

| Campo | Qué guarda |
|---|---|
| tipo | el tipo de trabajo |
| repo | el repo al que pertenece |
| recursos | los que toma (`issue-N`, `pr-N`, `update-<tag>`…) |
| tipo de cupo | el cupo por tipo que ocupa (`all`, `external-review`…) |
| estado | `queued`, `running`, `done` o `failed` |
| lease | quién lo tiene y hasta cuándo |
| intentos | cuántas veces se intentó |
| cuándo | cuándo se creó y cuándo se ejecuta (para lo diferido) |

- **El planificador crea trabajos.**
  - Los webhooks, con el mismo `scopeForEvent` de hoy.
  - La conciliación periódica: lo que hoy hace el tick, a la misma frecuencia, configurable en Ajustes.
  - Las acciones del tablero y del portal.
  - Un trabajo idéntico a uno en cola no se duplica.
- **Tomar un trabajo** es una transacción con `FOR UPDATE SKIP LOCKED` sobre el próximo trabajo cuyos recursos estén libres y cuyo cupo (por repo y por tipo) tenga lugar. Así se reemplazan `withSlots`, `withResourceLock` y los archivos de `.locks/` y `.ronin-slots/`.
- **Lease y heartbeat.** Quien ejecuta renueva el lease cada 30 s. Si el proceso muere, el lease vence y el trabajo vuelve a la cola. No hace falta mirar pids, y funciona igual cuando el ejecutor está en otra máquina.
- **Reintentos:** con un tope y espera creciente. El límite de uso de Claude no es un fallo: el trabajo vuelve a la cola para cuando la cuota se reinicie, como hoy hace el tick.
- **El runner local** es un loop dentro de ronin: toma trabajos hasta llenar sus turnos y corre cada uno en un proceso hijo, como hoy `launchWorker`, para que un trabajo que se cuelga no frene al resto.
- **El tablero** lee la cola, los turnos y lo que corre de la base, en una consulta.

Lo que **desaparece**:
- el cron, `flock` y `.tick.pending`;
- los handlers por evento como proceso propio;
- los locks con pid.

**Por pasos,** cada uno desplegable:

| Paso | Qué | Reemplaza |
|---|---|---|
| 3.1 | Tabla `jobs`, el planificador y el runner local en el servidor: el tick y los handlers son trabajos, con lease renovado por su propio proceso | el cron, `flock`, `.tick.pending`, lanzar handlers directo |
| 3.2 | Locks de recursos y cupos en la base, con lease | `.locks/` y `.ronin-slots/` con pid |
| 3.3 | Estado local en tablas (claims, comentarios procesados, firmas de fallas, bloqueos…) | `.ronin-state.*.json` |
| 3.4 | Índice de corridas | recorrer `logs/runs/` |
| 3.5 | Cuota de las cuentas de Claude | `logs/usage/` |

**Hecho (3.1):** `apps/api/jobs/store.ts`, `apps/api/jobs/runner.ts`, `apps/api/jobs/scheduler.ts`, `apps/api/jobs/child.ts` (DESIGN §14). Por ahora sin reintentos: un trabajo cuyo lease vence queda `lost` y el próximo tick concilia, como antes.

**Hecho (3.2):** `platform/locks/locks-db.ts`: tablas `locks` y `lock_waits`. `locks.ts` conserva su interfaz (`withResourceLock`, `pinResources`, `withSlots`) y elige la base o los archivos según `DATABASE_URL`. Los locks de los workers (preview, portal, reuniones) y el del estado local siguen en archivos: son de esta máquina y el paso 3.3 rediseña el segundo.

**Hecho (3.3):** `platform/state/local-state-db.ts`: tabla `repo_state`, una fila por entrada (repo, tipo, clave y su valor), en vez de una tabla por cosa: son diez listas chicas que se leen juntas y ninguna se consulta por sus columnas. `local-state.ts` conserva su interfaz y una escritura toca solo las entradas que cambiaron. Su lock pasa a la tabla `locks` (uno por repo, con lease) y no a una transacción, porque abarca llamadas a GitHub (el claim de un issue).

**Hecho (3.4):** `platform/agents/runs-store.ts`: tabla `runs`, una fila por corrida que `RunRecord` escribe al empezar y al terminar; la transcripción sigue en su archivo. `listRuns` lee la base y solo abre el archivo de una corrida en curso (sus pasos, y si su proceso sigue vivo; el de otra máquina no se puede saber y cuenta como en curso). Si el archivo dice que terminó y la base no (la base no respondía), la pone al día. Las filas no se podan con los archivos (14 días): la vista de suscripción, que mira 63 días, ve la historia completa. Desde #501 (B6b) cada fila guarda el trabajo para el que corrió (`runs.work_id`, la migración 0032 lo completa en las de un issue que el modelo tiene). El tablero une las corridas a su trabajo por ese id cuando el trabajo no tiene un issue de GitHub en su repositorio (`work:<id>`, `itemKey`). Lo que una corrida que escribe código lleva cambiado (#1345) está en `run_changes`, una fila por corrida en curso: la escribe su proceso (`platform/agents/run-changes.ts`), que mira el checkout cada pocos segundos como su usuario y con un índice propio, y la borra al terminar. La API lee solo la base, así que no necesita llegar al checkout.

**Hecho (3.5):** el uso de las cuentas de Claude (`platform/claude/claude-usage.ts`): tablas `claude_usage` (la última medición de cada cuenta, como documento) y `claude_usage_history` (todas). Las escribe el proceso de la corrida que recibe el `rate_limit_event`, sin hacerla esperar ni fallar. El límite alcanzado se marca en una sola sentencia sobre la última medición. Con esto la etapa 3 queda completa.

El claim entre supervisores por label (DESIGN §9) deja de hacer falta con un solo nodo central que reparte el trabajo. Se mantiene mientras haya instalaciones viejas y después se simplifica.

### `Host`: dónde se ejecuta

**Una interfaz para todo lo que hoy se hace directo en la máquina:**
- **git:** clonar, fetch, crear y borrar worktrees, commit y push, incluida la rama de evidencias;
- **ejecutar un comando** en un directorio, con su salida y un tope de tiempo;
- **archivos:** leer, escribir, copiar las capturas de una corrida;
- **`docker compose`** de las apps de prueba;
- **el MCP del navegador** y el `claude -p` de una tarea: su directorio de trabajo y las herramientas que recibe.

La única implementación es `LocalHost`. El código de dominio no vuelve a llamar a `execFile` ni a `fs` sobre el código del producto: lo hace a través de `Host`. Es lo que permite, más adelante, ejecutar en otra máquina (ver «Proyección») sin tocar los flujos.

**Hecho (4, comandos y procesos):** `platform/host/host.ts`, con `host()` y su única implementación, `localHost`:
- `exec` y `execBuffer`: un comando hasta el final (git, `docker compose`, `tailscale serve`);
- `runLogged` y `startLogged`: los pasos de una app de prueba, con su salida al log, y los dev servers en su grupo de procesos, que `stopGroup` detiene;
- `alive`, `freePort` y `browserMcp`: el MCP de Playwright que recibe `claude -p`.

Los ~70 `execFile` de los dominios y de `platform/git` pasan por ahí. No pasan por `Host` los procesos propios de ronin, que corren siempre en el central: `claude -p`, sus workers y `gh`. `test/structure.test.ts` falla si otro archivo importa `node:child_process`.

**Hecho (4, archivos):** `host().fs`, con lo que los dominios usan de `node:fs/promises` (`readFile`, `writeFile`, `appendFile`, `mkdir`, `rm`, `readdir`), más `exists` y `mkdtemp`; no tiene llamadas síncronas. Pasa por ahí todo lo que está en el checkout del producto o bajo el `worktreeBasePath` del repo activo: crear y barrer worktrees, el `.env` de cada uno, el manifiesto de la app y el estado de una app de prueba, la memoria de exploración y sus fichas, las previews, y lo que una tarea le prepara al agente o le deja escrito (el `mcp.json`, el archivo de agentes de la review, el resultado, las capturas). Son unas 160 llamadas: explorations 50, previews 25, commands 19, product-app 16, `platform/git` 15, portal 13, meetings 8, slices 6, review 4, `platform/agents` 4, deploys 2, items 1.

Siguen en `node:fs` los datos de ronin, que viven en el central: `config.*.dataDir` (portal, reuniones, catálogos de seeds), los logs y los registros de corridas, los ajustes, `.ronin-state.json`, las reservas de puertos de las previews, los criterios de review del propio repo de ronin y la salida de prueba (`dryRun`) de la review. Cuando un archivo cruza, se lee del host y se escribe en el central: las capturas que el portal guarda en el pedido.

Quedan fuera, a propósito:
- el Playwright que corre dentro del proceso de ronin (el login de los usuarios, las capturas de humo, `renderHtmlToPng`): escribe con su propio `fs`, y moverlo es mover el navegador al host;
- los candados en archivo bajo el `worktreeBasePath` (`.locks/`, `worktree-lock.ts`): coordinan a ronin, no son código del producto;
- las capturas de un pedido del portal, que `publishEvidence` le pasa a git en el host y el prompt del portal le pasa al agente: están en los datos del central. Con un solo nodo es la misma máquina; un runner remoto necesita copiarlas antes.

### API

- **Hono** como router, con `@hono/zod-validator` para validar cada entrada.
- **Capas:** rutas → servicios (los módulos de dominio actuales: `portal/`, `deploy/`, `meetings/`…) → repositorios. Una ruta no lee archivos ni la base: llama a un servicio.
- **Errores comunes:** un error de dominio (por ejemplo, `RequestError`) es un 400 con su mensaje. Lo demás es un 500 con un id que también queda en el log.
- **Contratos:** los tipos de cada endpoint se exportan desde el servidor y el frontend los importa (el cliente de Hono, o tipos compartidos). Un cambio en la API rompe el build del frontend, no la página.
- **No cambia:** los dos listeners (público y tailnet), la autenticación del tablero con GitHub, la sesión del portal, las cabeceras de seguridad y `X-Portal-Version`.
- **Migración:** por grupo de rutas (portal, pedidos, despliegues, métricas, ajustes, ítems). Hono se monta en el servidor actual, y las rutas viejas siguen respondiendo hasta que cada grupo pasa.
- **Carpetas por dominio:** las rutas de un dominio viven con él, junto a su servicio y su repositorio: `domains/portal/routes.ts`, `domains/deploys/routes.ts`… Lo que comparten todas (el cuerpo JSON con su tope, la validación con zod, los errores) está en `platform/http/middleware.ts`, y `apps/api/routes.ts` monta cada dominio.

**Hecho (6, portal):** la API del portal (`/api/portal/*`) en Hono: `domains/portal/routes.ts` y `domains/portal/routes-requests.ts`, montadas por `apps/api/http/portal.ts` con `@hono/node-server` sin tocar los `Request`/`Response` globales. Respondía y sigue respondiendo lo mismo: las pruebas HTTP de antes pasan sin cambios. `PortalApi` es el tipo que va a usar el cliente de la etapa 7.

**Hecho (6, tablero: el portal):** el tablero pasa a Hono de a un grupo. `apps/api/routes.ts` monta los que ya pasaron y `handleDashboard` le entrega sus paths, con la sesión y el acceso que ya revisó `tailnet.ts` en `c.env`. Lo responde `answer()` (`apps/api/http/hono.ts`), que escribe con `writeHead` y `end` como el resto del tablero. Primer grupo: el portal visto desde el tablero, `/api/requests/*` y `/api/portal-admin/*`, en `apps/api/dashboard/portal.ts`. Lo que ve cada sesión sale de `domains/access/visible.ts`. Segundo grupo: las reuniones (`/api/meetings/*`, `domains/meetings/routes.ts`); el permiso de cada cambio (`refusal`) también sale de `access/visible.ts`. Tercero: los despliegues (`/api/deploys/*`, `domains/deploys/routes.ts`); un error de dominio puede sumar datos a su respuesta (`details`: el plan nuevo de un release). Cuarto: las métricas (`/api/metrics/*`, `domains/metrics/routes.ts`), con la consulta validada con zod. Quinto: las exploraciones (`/api/explorations/*`, `apps/api/dashboard/explorations.ts`). Sexto: Ajustes (`/api/settings/*`, `domains/workspaces/routes.ts`), cada sección con su permiso. Séptimo: las corridas y sus capturas (`/api/runs/*`, `/api/evidence/*`, `apps/api/dashboard/runs.ts`); la transcripción en vivo es un `streamSSE` de Hono, y `answer()` escribe una respuesta `text/event-stream` a medida que llega y la corta cuando la persona se va. Octavo y último: el snapshot, Hoy y los ítems (`/api/snapshot`, `/api/today`, `/api/items/*`, `/api/repos/*/issues`), en `apps/api/dashboard/items/routes.ts`. Lo que leen pasa a `apps/api/dashboard/items/service.ts` y recibe el acceso de la sesión como argumento, en vez del `AsyncLocalStorage` de antes. Con esto **todo el tablero responde desde Hono**: `apps/api/http/dashboard.ts` solo le entrega cada pedido a `apps/api/routes.ts`. Los servicios de cada grupo viven hoy con sus rutas, en `domains/<dominio>/`. `DashboardApi` es el tipo para el cliente del tablero en la etapa 7.

### Frontend

- **Vite, TypeScript y React,** con TanStack Query para la caché y el polling, que el tablero y el portal usan en todos lados.
- **Primero el portal,** que es chico y aislado: sirve de piloto del build, del despliegue y de los tests de componentes.
- **Después el tablero, página por página:** cada página nueva en React se monta dentro del marco que dibuja `app.js`, hasta que `app.js` queda vacío. Al final el marco también pasa a React, y `app.js` desaparece.
- **Las carpetas de cada app web** (`src/apps/portal/`, `src/apps/dashboard/`): `src/pages/` (una página por archivo, o una carpeta cuando tiene varios: `pages/deploys/`), `src/components/` (lo que usan varias páginas), `src/lib/` (lo que no dibuja: textos, fechas, imágenes) y, en la raíz de `src/`, la entrada, el cliente de la API y lo que la app comparte (`main.tsx`, `api.ts`).
- **El build sale en `dist/public/dashboard` y `dist/public/portal`,** servido por ronin como hoy, con nombres versionados por hash.

**Hecho (7, portal):** la página del portal en React (`src/apps/portal/src/`), con Vite y TanStack Query, sobre el cliente `hc<PortalApi>`: los tipos de cada respuesta salen de las rutas, y `pnpm typecheck` revisa también la página. Se ve y se comporta igual que la de antes: las 16 pantallas (escritorio y teléfono) dieron idénticas píxel a píxel con los mismos datos, y un recorrido de 40 pasos (entrar, pedir, responder, la entrevista, el resumen, el prototipo, cancelar, el historial, el tema, salir) dejó lo mismo en las dos. El CSS, `theme.js` y el ícono quedan en `public/`, tal cual. Pruebas de componentes con jsdom y Testing Library.

**Hecho (7, tablero: Despliegues):** el tablero pasa a React por páginas. `src/apps/dashboard/` se arma con Vite en un solo `dist/public/dashboard/pages.js`, que `index.html` carga antes que `app.js`; `app.js` sigue dibujando el marco (la barra lateral, la barra de estado, las rutas) y monta cada página ya pasada donde va (`showPage`, `window.roninPages.mount`), con lo que la página le pide al marco (`Host`: el aviso, abrir un pedido, volver a entrar, el color del repo, lo que la barra lateral muestra de ella). `setCenter` la desmonta cuando el centro muestra otra cosa. Cada página lee la API con `hc<DashboardApi>` y TanStack Query, y se refresca sola. Primera: Despliegues, con su diálogo; se vio igual píxel a píxel que la de antes en escritorio y teléfono, y el mismo recorrido (el plan mientras se escribe el tag, el conflicto, las notas, publicar) mandó el mismo cuerpo. Siguen las demás páginas, de la más aislada a la ficha de un ítem.

**Hecho (7, tablero: Métricas):** las dos pestañas, Trabajo y Suscripción, son las páginas `metrics` y `subscription` (`pages/metrics/`); `app.js` solo decide cuál montar según la dirección (`/metricas`, `/metricas/suscripcion`). Lo que la página le pide al marco va por `Host`: abrir un ítem, abrir Ajustes, cambiar de pestaña, los repos y el nombre de cada tipo de tarea. El filtro, el orden y la fila abierta se guardan mientras la persona está en otra página, como antes en `S.mt`. Comparada con la de antes con los mismos datos inventados (calculados por `domains/metrics`) y el reloj fijo, en escritorio y en el teléfono: idénticas, salvo el suavizado de algunos bordes (8/255 como mucho).

**Hecho (7, tablero: Pedidos):** el listado de los pedidos del portal y la página de cada uno son las páginas `requests` y `request` (`pages/requests/`): los filtros y la paginación, las pestañas Actividad, Reproducción, Conversación, Para el equipo, Issue y Corridas, los diffs de los prototipos y de las reproducciones, las imágenes a pantalla completa y la transcripción de una corrida. `app.js` solo enruta (`/pedidos`, `/pedidos/<n>`) y le pasa a la página su número como prop; `showPage` la vuelve a montar cuando cambia. La pestaña Issue muestra el issue o el PR como su ficha, que sigue en `app.js`: la página le da un elemento y el marco lo dibuja ahí (`Host.requestDoc`). También van por `Host` el total de pedidos, si la sesión administra el portal y el enlace a sus cuentas en Ajustes. El filtro, la página, la pestaña y la corrida abierta se guardan mientras la persona está en otra página. `.react-page` pasa a `display: contents`, para que cada página ocupe el centro como cuando la dibujaba `app.js` (la columna con su propio scroll). Comparada con la de antes con pedidos inventados (todos los estados, un error con dos reproducciones, una entrevista, imágenes, diffs y una corrida en curso) y el reloj fijo, en escritorio, en una ventana baja y en el teléfono: 44 pantallas idénticas, salvo el suavizado (2/255 como mucho).

**Hecho (7, tablero: Ajustes):** todas las secciones de Ajustes (Perfil, Notificaciones, General, Usuarios con la página de cada persona y de cada cuenta del portal, Repos, Agentes, Cuentas de Claude, Exploración, Previews, Conexiones y Registro) son la página `settings` (`pages/settings/`), con su diálogo «Agregar persona». `app.js` sigue con la barra lateral de Ajustes y las direcciones (`/ajustes/<sección>[/…]`, `openAjustes`), y monta la página de nuevo en cada visita: la página pregunta qué mostrar (`Host.settingsView`: la sección, la persona, el repo, la cuenta del portal y el filtro) y lo vuelve a leer, como antes. Para cambiar de sección llama a `openAjustes` por `Host.openSettings`, y también pide quién mira (`session`), abrir los pedidos del portal y el tema. Cada campo se guarda al salir de él, con los mismos cuerpos que antes, y la sección se vuelve a dibujar con lo que contestó el servidor. La búsqueda, el filtro de Usuarios y el enlace de una cuenta del portal se guardan mientras la persona está en otra página. Las cuentas del portal solo las leía Ajustes, así que salen de `app.js`. Donde `app.js` monta una página (`.react-page`) ya no hay una caja propia: la página se desplaza dentro de su columna también en una ventana baja, como antes de React (en Despliegues y Métricas se salía de la columna). Comparada con la de antes con datos inventados y el reloj fijo, en escritorio y en el teléfono (76 capturas, como administrador y como miembro, en un recorrido que cambia cada tipo de campo): los 40 POST del recorrido mandaron los mismos cuerpos, y las capturas dieron iguales salvo el suavizado de algunos bordes de letras.

**Hecho (7, tablero: Reuniones):** la lista y la página de una reunión son las páginas `meetings` y `meeting` (`pages/meetings/`): las pestañas, la revisión de las propuestas (marcar, cambiar títulos, descripciones, proyecto, ciclo y líder), crear o descartar, leerla de nuevo, la actividad, las corridas con su transcripción y el diálogo para subir las notas. `app.js` solo enruta (`/reuniones`, `/reuniones/<n>`) y le pasa a la página lo que dice la dirección como props (`showPage(name, head, props)`): el número, y la corrida a abrir cuando se eligió una de sus corridas en otro lado. `Host` sumó abrir la lista o una reunión, qué puede la sesión en un repo, quién es, la planificación de Linear del repo, el markdown de GitHub limpio (el `md` de `app.js`), si la barra lateral tiene un ítem y volver a leer el snapshot. La tarjeta y la transcripción de una corrida quedan en `lib/runs.tsx`, para las páginas que siguen. La pestaña, lo abierto y lo que se lleva revisado se guardan mientras la persona está en otra página, como antes en `S.reu`. Como `.react-page` va entre el centro y la página, `app.css` lo deja fuera del diseño (`display: contents`): así `.pd-body` vuelve a ser lo que se desplaza y la barra de aprobar queda abajo. Comparada con la de antes con datos inventados y el reloj fijo, 48 pantallas en escritorio y teléfono (la lista, cada pestaña, la revisión con cambios, crear, descartar, leerla de nuevo, subir notas pegadas y repetidas): idénticas salvo el suavizado (4/255 como mucho), y los cuerpos que se mandan al subir, aprobar, descartar y reintentar, iguales byte a byte.

**Hecho (7, tablero: Hoy):** la página de inicio es la página `today` (`pages/today/`): los números del día con su semana, lo que necesita tu atención, el ciclo de Linear de cada repo con su gráfico (y el día bajo el puntero), el desglose por proyecto y por persona, y las últimas 12 horas de corridas con su tooltip. Lee `/api/today` con TanStack Query cada 5 segundos, como el marco lee el snapshot, y el snapshot ya no lo trae. Lo que muestra de la barra lateral (los ítems, las previews, los repos) lo lee del snapshot del marco por `Host.snapshot`, y se vuelve a dibujar cada vez que el marco dibuja (`Host.subscribe`). También van por `Host` el proyecto de Linear que filtra la barra lateral (`project`, `setProject`), el color de cada proyecto y abrir un ítem en una de sus corridas (`openRun`). Le cuenta al marco lo que leyó (`read`), porque la barra lateral colorea los proyectos también por los del ciclo. «Ver los N» se guarda mientras la persona está en otra página, como antes en `S.attAll`. `snapshot()` y `todayWithCycles()` dejan de devolver `unknown`, así que sus respuestas tienen tipo en el cliente. Comparada con la de antes con datos inventados (dos repos, corridas que se pisan y con cada estado, dos ciclos, cinco PRs esperando, previews, y sin nada) y el reloj fijo, en escritorio, en una ventana baja (desplazada hasta abajo) y en el teléfono, con el puntero sobre el gráfico y sobre una corrida, «Ver los 5» y filtrar por un proyecto: 11 pantallas iguales salvo el suavizado (2/255 como mucho).

**Hecho (7, tablero: Exploraciones):** la lista de las apps y la página de una app sin PR de exploración son las páginas `explorations` y `exploration` (`pages/explorations/`), con sus pestañas Corridas (cada corrida con sus funciones, sus fichas y sus agentes, y la transcripción del que se abre) e Inventario, y el diálogo «Explorar ahora». `app.js` solo enruta (`/exploraciones`, `/exploraciones/<owner>/<repo>/<app>`) y le pasa a la página el repo y la app. Las apps salen del snapshot y lo que les suma `/api/explorations`, que `app.js` sigue leyendo porque la barra lateral cuenta las fichas por decidir: la página los pide al marco (`Host.explorations`) y se vuelve a dibujar cuando cambian (`Host.subscribe`). La página de una app con PR sigue siendo la del PR, en `app.js`, pero sus pestañas Corridas e Inventario son las mismas de React: `app.js` las monta donde van, de una vez (`mount(…, sync)`), para que el scroll que vuelve a poner encuentre la página con su alto. «Explorar ahora» también lo abre la cabecera del PR, así que el diálogo es una página que `app.js` monta aparte (`Host.exploreNow`); al lanzar, avisa al marco (`Host.explored`), que marca la app como arrancando y vuelve a leer el snapshot. La pestaña y el agente abierto se guardan mientras la persona está en otra página, como antes en `S.xpl`. Comparada con la de antes con datos inventados (cuatro apps, una explorando y otra bloqueada por ella, corridas en curso, con fallas, cortadas y de antes del registro, un inventario con funciones retiradas y excluidas, el diálogo, su error y el PR de exploración con sus pestañas) y el reloj fijo, en escritorio, en una ventana baja y en el teléfono: 47 pantallas idénticas salvo el suavizado (1/255 como mucho), y los cuerpos que manda «Explorar ahora», iguales byte a byte.

**Hecho (7, tablero: la página de un ítem):** la página de un issue o de un PR es la página `item` (`pages/item/`): la cabecera (con la de un PR de exploración, que es la de su app y ahora comparte `XplHead` con la página de la app), las acciones con su menú y su diálogo, la actividad con la corrida en curso, la transcripción de una corrida (y la página de lo que no es issue ni PR, como la entrada de un release en Novedades), las pestañas del issue y del PR con sus secciones, su estado y su conversación, la barra para decidir un PR de ronin (Aprobar, Ajustar, Cerrar), el panel de revisión y los atajos (1–9, j/k, d/u, gg/G, ]p/[p, M, A/P/X, Esc). `app.js` la monta con `showPage('item', cabecera, { id }, '', cola)`: las pestañas de los ítems abiertos van arriba y la columna de contexto del teléfono abajo, y `showPage` las vuelve a dibujar sin volver a montar la página (antes, Hoy se volvía a montar cuando cambiaba una pestaña). Lo que se lee del ítem (el detalle de GitHub, las corridas, la corrida que se muestra con su transcripción en vivo, la pestaña y la corrida elegidas) lo sigue leyendo `app.js`, porque la columna de contexto, la barra lateral y las pestañas Archivos y Fichas también lo usan: la página lo pide por `Host.item`, que se arma de nuevo cada vez que el marco dibuja, y pide cambiarlo por `Host.showRun`, `showDoc` y `reread`. Archivos y Fichas siguen en `app.js` hasta sus propios PRs: la página les deja el lugar (`Host.itemTab`), `app.js` las dibuja ahí y se queda con sus teclas (j/k y v; j/k, a, c y r), salvo que la página tenga algo abierto (`blocks`); el panel de revisión, que es de la página, se abre también desde la barra de Archivos, en el lugar que esta le deja (`.rpanel-slot`). Las teclas de la página van antes que las del marco y lo que toma no le llega. La pestaña Issue de un pedido del portal usa la misma conversación en React (`pages/requests/components/Request/GitHub.tsx`), y `app.js` solo lee el ítem mientras se muestra (`Host.watchItem`). Comparada con la de antes con datos inventados (el PR de ronin con secciones, conflictos, checks que fallan, comentarios, reviews e hilos; el PR de una persona; un PR de exploración; la entrada de un release en Novedades; un issue con una corrida en curso, otra fallida y los pasos de una preview; la pestaña Issue de un pedido) y el reloj fijo, en escritorio, en una ventana baja y en el teléfono, con el menú, una acción, Aprobar, Ajustar, Cerrar, la ayuda de los atajos, j/k, el panel de revisión desde la cabecera y desde Archivos y la transcripción de un grupo: 87 pantallas, 85 iguales salvo el suavizado de algunos bordes (23/255 como mucho); en las otras dos, en el teléfono, la página nueva no vuelve al principio lo que tiene scroll propio (la barra de las corridas, el panel de revisión) cuando se elige algo ahí, porque ya no se dibuja de nuevo. Los 7 POST del recorrido (la acción, el ajuste y la revisión) mandaron los mismos cuerpos.

**Hecho (7, tablero: Archivos):** la pestaña Archivos de un PR (y del PR que mueve un issue) es parte de la página `item` (`pages/item/files/`): el árbol con su filtro y lo visto, cada diff unificado o lado a lado, mostrar más líneas, los diffs grandes plegados, los hilos bajo su línea (responder, resolver, plegados si están resueltos), el editor con la sugerencia y la vista previa, la revisión pendiente de la persona (editar y borrar sus comentarios) y el panel de revisión bajo la barra. La página lee `/api/items/<key>/files` y `/files/mine` con TanStack Query cuando se muestra la pestaña o cuando el panel de revisión o una decisión la piden, otra vez cada 30 segundos mientras se ve y después de cada escritura (`files/model.ts`); ya no pasa por el marco, y `Host` pierde `loadFiles`, `goFile`, `ItemView.files` y el puente del panel (`.rpanel-slot`, `drawn`, `review`). `j`, `k` y `v` de Archivos y el `Escape` del editor son de la página. Lo que se mira (el archivo, lo plegado, las líneas abiertas, el filtro, el editor a medio escribir) se guarda mientras la persona está en otra pestaña. La ruta de `files/content` valida su consulta, así el cliente la tipa. Dos cosas cambian sin querer cambiar: un comentario de ronin en un hilo lleva la etiqueta «bot», que `app.js` buscaba en un dato que no venía; y como la pestaña ya no se redibuja entera, el scroll no salta al plegar un archivo en el teléfono ni el archivo marcado en el árbol se corre al llegar al final con `j`. Comparada con la de antes con datos inventados (archivos agregados, borrados, renombrados con y sin cambios, binarios y uno de 450 líneas; hilos abiertos, resueltos, desactualizados y sobre el archivo; una revisión pendiente con un hilo nuevo, una respuesta y un comentario de archivo) y el reloj fijo, en escritorio, en una ventana baja y en el teléfono, en un recorrido de 26 pasos (filtrar, el árbol, `j`/`k`, `v`, mostrar más, lado a lado, comentar un rango con sugerencia, responder, resolver, editar y borrar lo pendiente, comentar el archivo, plegar, el panel y saltar a un comentario) y otro de 5 en el PR de ronin: los 26 POST iguales byte a byte, los mismos avisos, y 87 pantallas iguales salvo el suavizado y el texto de algunas cabeceras fijas corrido un píxel, menos las dos del teléfono donde se pliega un archivo.

**Hecho (7, tablero: Fichas):** la pestaña Fichas de un PR de exploración es parte de la página `item` (`pages/item/Fichas.tsx`, `FichaDialog.tsx`, `fichas.ts`): la lista por grupo con su avance y sus filtros, cada ficha con sus capturas (el antes, el después y el anterior a que ronin lo rehiciera), la pantalla completa, el cambio borrador, su conversación y la caja para comentarla, marcarla para aprobar, y los diálogos de rechazar, pedir cambios, un issue aparte y una pregunta. Los dos diálogos sobre el PR entero (el comentario general y finalizar la revisión) los abre la cabecera de la página. La página lee las fichas ella misma (`/api/items/<key>/exploration`, con TanStack Query, más seguido mientras una espera a ronin) y las vuelve a leer después de cada comentario; `exploration()` deja de devolver `unknown`, así que la respuesta tiene tipo en el cliente. Sus teclas (j, k, a, c, r) se las pasa la página, y la pantalla completa toma las suyas mientras está abierta. La ficha abierta sigue en `app.js`, porque va en la dirección (`?f=`): la página la pide y la cambia por `Host.ficha` y `Host.showFicha`. Los filtros y la captura elegida se guardan mientras la persona está en otra página; lo marcado para aprobar sigue en el navegador, como antes. Salen de `Host` `explorationDialog` y el contador de fichas de `ItemView`, y, como Archivos ya está en React, también `itemTab` y lo que quedaba del puente: la página del ítem es toda de React, y `app.js` solo le da lo que lee del ítem. La pestaña ya no se dibuja de cero en cada cambio: `.frows` y `.fdetail` no anclan el scroll, para que una ficha que cambia de grupo no mueva la lista, y una ficha nueva empieza arriba. La captura del después anterior se lee de `previousAfterImage`, como la escribe el servidor desde el #283 (antes buscaba `despuesAnterior` y el botón «ver la anterior» no salía). Comparada con la de antes con datos inventados (siete fichas en todos los grupos, de escritorio y de teléfono, con varias capturas del antes, un después rehecho, un cambio borrador, hilos con una respuesta de ronin y una mención a `@ronin-agent`) y el reloj fijo, en escritorio, en una ventana baja y en el teléfono, en un recorrido de 37 pasos (los filtros, j y k, las capturas, la pantalla completa, marcar, cada diálogo, comentar y finalizar): 110 pantallas iguales salvo el suavizado (14/255 como mucho), y los 18 cuerpos que se mandan, iguales byte a byte.

**Hecho (7, tablero: el marco):** el marco del tablero también pasa a React (`src/shell/`) y `app.js` desaparece: todo el tablero es una app de React, que Vite arma en un solo `dashboard.js`, lo único que carga `index.html`. `shell/state.ts` es lo que antes era el estado de `app.js` (`S`), con sus acciones y sus rutas: qué está abierto (el ítem, la página, las pestañas, los filtros de la barra lateral), lo que se leyó de cada ítem (el detalle, las corridas, la corrida que se muestra y la que sigue en vivo) y lo que la barra lateral cuenta de las exploraciones; cada cambio avisa a quien lo dibuja. El snapshot es una consulta de TanStack Query (cada 5 segundos mientras se ve la página) en la misma caché que las páginas, y la barra lateral lee de esa caché lo que antes cada página le contaba: si hay un despliegue en curso y los proyectos de los ciclos de Hoy (`Host.read` se va). La barra lateral (con la de Ajustes), la columna de contexto (también bajo la página en el teléfono), la barra de estado, las pestañas de los ítems abiertos, el login, el aviso, la ayuda de los atajos, el diálogo de un issue nuevo y Explorar ahora son componentes de `shell/`; los diálogos y los avisos van al `body`, como antes. Las direcciones son las mismas, con atrás y adelante: `openPortalPath` pasa de la dirección al estado y `route()` del estado a la página. Las páginas casi no cambian: piden lo que necesitan del marco por `Host`, que ahora implementa `shell/page-host.ts`; cada una va en su propia caja de errores, como cuando tenía su raíz, y se vuelve a dibujar solo con lo que lee. El markdown de GitHub pasa a `lib/md.ts`, y marked, DOMPurify y los íconos de GitHub a `vendor/`, dentro del bundle. Comparada con la de antes con datos inventados y el reloj fijo, en escritorio, en una ventana baja y en el teléfono: un recorrido del marco (todas las filas de la barra lateral, sus filtros y la búsqueda, Linear, la cola, abrir un número que no está, las pestañas, la columna de contexto de un ítem bloqueado, con preview y cerrado, una sesión que no es de administrador, todas las páginas desde la barra lateral con atrás y adelante, la ayuda, `]p`, el issue nuevo con su vista previa, Linear y un `/spike`, su error, el login y una sesión que vence) más los recorridos de las páginas que ya estaban (Hoy, Exploraciones, Métricas, Despliegues, la página de un ítem, Archivos y Fichas). De los 112 pares del marco, 107 dieron iguales o con diferencias de suavizado, y en 4 el foco se queda en el botón que se tocó, que `app.js` perdía al volver a escribir la barra lateral. Las páginas dieron lo mismo que en sus PRs, y los cuerpos de los POST, iguales byte a byte.

**Hecho (7, tablero: el puente entre el marco y las páginas, #312):** ahora que todo es una app de React, las páginas ya no le piden al marco lo que leen: lo leen con hooks (`shell/hooks.ts`). El snapshot, el detalle de un ítem y sus corridas, la corrida que se muestra y la lista de las exploraciones son consultas de TanStack Query en la caché que comparten el marco y las páginas (`useSnapshot`, `useItem`, `useWatchedItem`, `useExplorations`); `S.snap` es esa misma consulta, no una copia. El SSE de la corrida en vivo agrega sus líneas a la consulta de la corrida. Lo que el marco tiene abierto (la pestaña y la corrida de un ítem, el proyecto de Linear, la sección de Ajustes, la ficha de `?f=`) sigue en `shell/state.ts`, y las páginas lo leen y lo cambian con sus funciones (`showDoc`, `showRun`, `setProject`…). Lo que queda del puente es `ShellActions` (`useShell()`): ir a otro lado (abrir un ítem, una corrida, un pedido, una reunión, Ajustes, Métricas, Exploraciones, `]p`) y decir algo (el aviso, la sesión que venció, la ayuda de los atajos). `Host` se va con ese nombre, que se confundía con el `host()` de `platform/host`, y `openPedido` y `openPedidos` pasan a `openRequest` y `openRequests`, como las demás acciones del marco (`openMeetings`, `openSettings`…). Lo que el marco y la página del ítem calculaban por separado (las pestañas, `decidable`, `reviewable`, `sameLogin`, el nombre de cada tarea, la URL de una captura) vive una sola vez en `lib/`. Los tests de las páginas dejan de armar un `Host` falso: dibujan la página sobre la caché del marco con los datos inventados (`test-shell.tsx`) y miran lo que cambió (la pestaña, lo que se volvió a leer), no a quién se llamó. Comparada con la de antes con datos inventados y el reloj fijo, en escritorio, en una ventana baja y en el teléfono, en recorridos del marco, de una sesión que no es de administrador, de Hoy, Exploraciones, Métricas, Despliegues, la página de un ítem (con una corrida en vivo que termina), Archivos y Fichas: 239 pantallas idénticas píxel a píxel, y los 24 POST, iguales byte a byte.

### Docker

**Una sola imagen,** `ronin`, con:
- Node;
- el CLI de Claude;
- git y `gh`;
- el Chromium de Debian;
- el cliente de Docker y el plugin de compose.

El compose de una instalación:

| Servicio | Qué es |
|---|---|
| `ronin` | La API: los webhooks, el portal y el tablero. Solo encola |
| `runner` | El planificador y el runner local, con la misma imagen (#325) |
| `procs` | Un contenedor mínimo cuyo espacio de PIDs comparten `ronin` y `runner` |
| `postgres` | La base, con su volumen |
| `tailscale` | Publica el tablero en la tailnet (sidecar, con su estado en un volumen) |
| `docker` | Un Docker propio (Docker-in-Docker) donde corren las previews, los prototipos y las reproducciones. ronin le habla por TCP con TLS; el socket del host no se monta |

**Volúmenes:**

| Volumen | Qué guarda |
|---|---|
| `ronin-files` | archivos |
| `ronin-repos` | clones y worktrees |
| `ronin-claude` | una carpeta por cuenta de Claude |
| `ronin-agents` | el programa del agente, una carpeta por versión |
| `postgres-data` | la base |
| `tailscale-state` | el estado de Tailscale |
| `docker-data` | imágenes y volúmenes del Docker propio |

**Los worktrees** viven en `ronin-repos`, montado también en el servicio `docker` en la misma ruta. Los bind mounts de un `docker compose` lanzado desde ronin apuntan a la misma ruta dentro del Docker propio.

**El portal público** sigue detrás del proxy que ya existe; el compose solo publica el puerto del listener público.

**`ronin init`** es un asistente de una vez:
1. arma el `.env` (secretos generados, la URL del portal, la cuenta de GitHub de ronin);
2. crea el primer admin;
3. registra los repos;
4. pide un `claude login` por cuenta dentro del volumen.

**Instalar** es clonar, `ronin init` y `docker compose up -d`.

**Respaldos:**
- **Postgres:** un `pg_dump` diario desde el propio compose.
- **El volumen `ronin-files`:** una instantánea con restic.
- **Destino:** el que diga el `.env` (S3 compatible o SFTP).
- **Retención:** 7 diarios y 4 semanales.
- `ronin-repos` y `docker-data` no se respaldan: se reconstruyen solos.

**Recuperar en otra máquina:**
1. clonar;
2. `ronin restore <respaldo>`: trae la base y los archivos;
3. `docker compose up -d`;
4. un `claude login` por cuenta.

Los trabajos que estaban corriendo vuelven a la cola cuando vencen sus leases. La guía queda en el sitio de documentación y se prueba una vez por etapa.

**Hecho (5):** la imagen (`Dockerfile`), el compose (`compose.yml`), `ronin init` y los respaldos. La guía, en el sitio: [Instalar con Docker](https://oskr814.github.io/ronin/operar/docker/) y [Respaldar y recuperar](https://oskr814.github.io/ronin/operar/respaldos/).
- **La imagen** se construye en tres pasos (el build con pnpm, las dependencias de producción, la final) y corre `node dist/apps/api/main.js` detrás de `docker/entrypoint.sh`, que configura git y `gh` con el token de ronin, clona los repos de `repos.json` que falten y publica el tablero. Trae Node 24 y pnpm, git, `gh`, el cliente de Docker con compose y buildx, el CLI de Tailscale (sin el daemon) y el Chromium de Debian (#1381: el que descarga Playwright es Google Chrome for Testing con Widevine, que no se puede publicar en una imagen); ronin lo abre por `RONIN_CHROMIUM`, y fuera de la imagen, sin esa variable, usa el de Playwright. Pesa 1,99 GB según `docker images` (#311; eran 3,81), 1,4 GB en disco: un solo Chromium, el completo en headless, para las capturas y el MCP del navegador, que usa el Playwright de ronin por un override de pnpm; sin el headless shell; del sistema, solo las librerías que trae el paquete de Chromium y las fuentes Liberation y Noto Color Emoji (sin Xvfb ni su Mesa, sin fuentes CJK ni tailandesas); sin `gnupg` ni `openssh-client`. Claude Code y Codex no vienen en la imagen: cada instalación descarga de npm el que usa (#1381, DESIGN.md §7.4). buildx se queda porque Compose construye con él. Corre como root, con `IS_SANDBOX=1` para que Claude Code acepte `bypassPermissions`: el contenedor es el sandbox.
- **De dónde sale la imagen (#1381):** con `RONIN_VERSION` en `.env`, los compose usan la publicada (`ghcr.io/oskr814/ronin:<versión>`); sin ella, la que se construye del checkout (`ronin:<RONIN_IMAGE_TAG>`). `scripts/image.sh` lo decide para los scripts que levantan ronin: una instalación nueva fija la última release, y una que ya construía la suya sigue así hasta que se le pide cambiar. Antes de cambiar de versión comprueba que la imagen conozca todas las migraciones aplicadas en la base: si falta alguna, no toca nada. La imagen trae en `/app/install` los compose y los scripts de su versión: `scripts/install.sh` los saca a una carpeta, sin clonar el repositorio, y al cambiar de versión `sync_files` los reemplaza por los de la nueva. Una copia del repositorio, que se reconoce por su `Dockerfile`, usa siempre los suyos.
- **La red:** `tailscale`, `tailscale-previews`, `ronin`, `runner` y `docker` usan la red del servicio `net` (`network_mode: service:net`), un busybox que solo espera. La red no es la de `tailscale` porque un contenedor que se une a la de otro la pierde cuando ese otro se reinicia (sigue en el namespace viejo, solo con `lo`), y `tailscale` se reinicia solo si arranca sin conexión, como después de un corte de luz. Para todos, `127.0.0.1` es el mismo: el tablero sigue escuchando solo ahí; los puertos que publica el Docker propio para una preview (siempre en `127.0.0.1`, `domains/runtime/app/env.ts`) los alcanzan ronin, el navegador de los agentes y Tailscale; y `tailscale serve`, por el socket del sidecar en un volumen compartido, publica el tablero y las previews como antes. Así el código de las previews no cambia. Tailscale corre en modo userspace: sin `/dev/net/tun` ni `NET_ADMIN`.
- **El Docker propio** es `docker:dind` con TLS: ronin le habla en `tcp://localhost:2376` con los certificados de cliente que el servicio genera al arrancar, en un volumen de solo lectura para ronin. `ronin-repos` se monta en `/repos` en los dos, y cada repo se clona en `/repos/<owner>/<nombre>/repo`, con sus worktrees al lado: dos repos nunca comparten la carpeta de worktrees.
- **Volúmenes:** los de la tabla de arriba, más `tailscale-socket` (el socket del sidecar, compartido con ronin) y los certificados del Docker propio. Las rutas de datos las fija `compose.yml` en `/data` (el volumen `ronin-files`) y pisan las del `.env`.
- **`ronin init`** (`src/apps/cli/init.ts`, con su parte pura en `env-file.ts`) arma el `.env` a partir de `.env.example` y del `.env` que haya, pide lo que falta, genera los secretos, suma los repos a `repos.json` (en el volumen de datos) y migra la base. El primer administrador va en `DASHBOARD_ADMINS`. `scripts/init.sh` lo corre en el servicio `init` del compose (perfil `tools`), que monta el checkout en `/install`. `repos.json` sigue siendo un archivo; pasarlo a la base queda para después.
- **La API y el runner, separados (#325):** la imagen arranca como `api` (`apps/api/main.ts` con `RONIN_ROLE=api`: los listeners, sin planificador ni runner) o como `runner` (`apps/api/jobs/main.ts`). `server`, el default, sigue siendo todo en un proceso, para la instalación a mano. La API no lanza procesos: un worker que pida (Explorar ahora) va a la cola como un trabajo `worker`, que el runner arranca y da por terminado enseguida. Así redesplegar la API no corta nada.
  - **El drain:** con SIGTERM, el runner deja de tomar trabajos y sale cuando no queda ningún otro proceso de su contenedor: los trabajos, los agentes y los workers que lanzaron, cada uno en su propia sesión (`jobs/drain.ts`). Los distingue por el cgroup, que Docker da a cada contenedor. No espera a los procesos de las apps (los dev servers de una preview, de un prototipo o de una exploración), que `appEnv` marca con `RONIN_APP_PROCESS=1`: no son trabajo por terminar, viven hasta que la preview se baja. Tampoco espera a lo que una corrida de un agente dejó corriendo (#1066): cada corrida marca el entorno del agente con `RONIN_AGENT_RUN=<pid>:<corrida>`, el pid del proceso de ronin que la corre, y un proceso marcado cuyo proceso de ronin ya no existe es un resto (un dev server que el agente nunca paró), no trabajo. Además, al terminar, la corrida mata lo que queda vivo con su marca (`agents/leftovers.ts`). Se van con el runner, y la preview con ellos; el tick la da por vencida después. El tope es el `stop_grace_period` del servicio (45 minutos); lo que lo pase se corta y el reaper lo marca perdido. En modo personal (#503) la cola corre en el mismo proceso del servidor, y para igual (`jobs/stop.ts`, `drainOnSignals`, que usan los dos): antes el servidor era el PID 1 de su contenedor sin atender SIGTERM, y Docker lo mataba con las corridas adentro al final de sus 30 minutos. Ahora `compose.local.yml` le pone un `init` que le pasa la señal y recoge lo que dejan las corridas.
  - **Los procesos compartidos:** `pidAlive` decide si una corrida, un lock o un worker sigue vivo, y todos los contenedores tienen el mismo hostname (el de `net`, `TS_HOSTNAME`). Por eso `ronin` y `runner` comparten el espacio de PIDs de `procs` (`pid: service:procs`), como comparten la red de `net`: cada uno ve vivos los procesos del otro. El init de `procs` reapea los workers huérfanos de los dos; Docker no le da init propio a un contenedor que comparte PIDs. `procs` no tiene código de ronin y no se redespliega.
  - **Las migraciones** las corren los dos al arrancar, con el lock de Kysely. Como la API nueva puede migrar con el runner viejo todavía vivo (o al revés), cada migración tiene que servirle a las dos versiones: primero se agrega lo nuevo, y lo viejo se quita en un despliegue posterior.
  - **Lo que se pierde al redesplegar la API:** los webhooks que espera juntar (`webhookDebounceMs`) antes de encolarlos. Los retoma el tick siguiente, como antes.
- **Respaldos:** `scripts/backup.sh` deja `<destino>/<día>/` con el `pg_dump` (formato custom), un `tar` del volumen de datos y el `.env`, cada uno cifrado con age para la clave pública de `BACKUP_AGE_RECIPIENTS` (la privada vive fuera de la máquina; sin la pública no respalda), y un manifiesto, y aplica la retención (7 diarios y 4 semanales). `scripts/restore.sh` los trae de vuelta. **Sin restic por ahora:** un `tar` y un `pg_dump` se restauran con lo que trae cualquier máquina con Docker, sin otra herramienta ni credenciales de un destino remoto. Copiar los respaldos fuera de la máquina, y programarlos con el cron del host, queda a cargo de quien opera; restic con un destino del `.env` es el paso siguiente si hace falta.

**Lo que falta de la etapa 5:**
- **Mover la instalación actual a compose.** Lo hace una persona, en una ventana anunciada, con los pasos de [Pasar una instalación a mano a Docker](https://oskr814.github.io/ronin/operar/docker/#pasar-una-instalación-a-mano-a-docker): preparar el `.env` (más `TS_AUTHKEY` y `TS_HOSTNAME`); cambiar la URL del tablero y el callback de la OAuth App al nodo nuevo; aplicarle al tag del nodo la política de `PREVIEW_PORT_RANGE`; esperar la cola quieta y bajar las previews; frenar el servicio de systemd; armar un respaldo con el formato de `backup.sh` (el `pg_dump` del Postgres de `compose.postgres.yml` y las carpetas de datos, con las rutas de `repos.json` pasadas a `/repos/…` y `/claude/…`); restaurarlo; `docker compose up -d`; y un `claude login` por cuenta. Volver atrás es `docker compose down` y `pnpm server:setup`.
- **Probarlo en real:** la imagen se construye y el compose valida, pero todavía nadie lo levantó con una tailnet, una preview y un agente de verdad.
- **Un despliegue corta lo que corre.** Con systemd, `KillMode=process` dejaba terminar a los handlers y sus agentes; recrear el contenedor los corta, y sus trabajos quedan `lost` hasta el tick siguiente.
- **Las herramientas de los productos:** los agentes corren las pruebas de cada repo dentro del contenedor `ronin`, que trae Node y pnpm. Un producto que necesite otra cosa en la máquina (otro lenguaje, un binario) no la tiene.
- **El destino remoto de los respaldos** y su programación desde el propio compose, en vez del cron del host.

### Rendimiento

> **Hecho** (etapa 1): ver [`DESIGN.md` §21](DESIGN.md#21-tiempos-235-etapa-1).

Antes de optimizar nada, se mide (etapa 1):
- **Cada request** de la API del tablero y del portal: cabecera `Server-Timing` (lectura de datos, GitHub, armado) y una línea de log para los que pasan de 500 ms.
- **Cada paso del tick:** su duración en el log, junto al `tick_complete` que ya existe.

Con esa línea base, cada etapa dice si mejoró o empeoró. Candidatos que ya se ven en el código, para confirmar con la medición:
- **Pedidos del portal:** se leen abriendo un archivo por pedido en cada consulta del tablero y del portal.
- **El resumen del tablero:** recorre los directorios de corridas.
- **El portal:** consulta cada 2 s mientras ronin trabaja.

La base de datos resuelve los dos primeros.

## Decisiones

| Tema | Decisión | Por qué |
|---|---|---|
| Base | Postgres | Varias conexiones y procesos escribiendo, colas con `SKIP LOCKED`, respaldos estándar. Abre la puerta a un nodo central con runners. |
| Acceso a datos | Kysely sobre `pg`, migraciones versionadas | Consultas tipadas y visibles; sin ORM. |
| Cola | Tablas propias (`jobs`, `resource_locks`, `slots`) con `FOR UPDATE SKIP LOCKED` | Necesita recursos exclusivos por issue o PR y cupos por repo y por tipo, que una librería como pg-boss no modela; y el tablero la tiene que leer tal cual. |
| Router | Hono, con zod | Liviano, sobre Request/Response estándar, rutas tipadas y un cliente con los mismos tipos para el frontend (`hc<typeof app>`), sin generar código. Se evaluó NestJS, que el equipo conoce: da estructura (módulos, guards, pipes) pero suma mucha dependencia y ceremonia para unas 40 rutas, pide decoradores y es incómodo con el ESM de ronin, y su contrato con el frontend pasa por OpenAPI y un generador. Lo que se toma de su enfoque: middlewares para sesión, validación, errores y tiempos, y servicios separados de las rutas. |
| Frontend | Vite, TypeScript, React, TanStack Query | El equipo ya usa React en los productos; el polling y la caché son el patrón dominante. |
| Contenedores | Una imagen, Compose, Docker-in-Docker para las apps de prueba | Instalar y recuperar con pocos pasos; aislar las apps de prueba del host. |
| Respaldos | `pg_dump` diario y un `tar` del volumen de archivos, a una carpeta del `.env`; 7 diarios y 4 semanales. restic más adelante, si hace falta un destino remoto | Lo único que no se reconstruye solo es la base y los archivos. Un `tar` se restaura en cualquier máquina con Docker, sin otra herramienta. |

## Proyección: runners y ejecución distribuida

En curso en #1340. Reemplaza la proyección de #235, donde Claude corría solo en el central y usaba las herramientas del runner por MCP sobre SSH.

- **El nodo central conserva el flujo, la base y las decisiones;** un runner solo ejecuta. Una instalación de una sola máquina sigue funcionando sola.
- **Un runner es de un solo workspace** y lo comparten todos sus trabajos. Nunca recibe trabajo, código ni credenciales de otro.
- **El runner abre todas las conexiones,** por HTTPS, a la dirección del tablero en la tailnet. No llega a la base ni recibe `RONIN_CONNECTIONS_KEY`.
- **Las credenciales, por corrida:** el central abre las que necesita y las envía; el runner las tiene solo en memoria. Quien controla la máquina puede verlas mientras se usan.
- **El agente corre en el runner,** con sus herramientas nativas. Sus commits vuelven al central, que los comprueba, sube la rama, abre el pull request y comenta: ningún permiso de escritura sale del central.

**Hecho (etapa 1: alta, conexión y estado).**
- `platform/runners/protocol.ts` tiene los mensajes que comparten los dos lados, con su versión (`PROTOCOL`): si no coinciden, el central responde 426.
- `domains/runners/` guarda las máquinas (tabla `runners`, migración `0119`): el código de alta, de un solo uso y de 15 minutos, y la credencial del runner, ambos solo como hash.
- `apps/api/http/runner-api.ts` atiende `/api/runners/*` en el listener de la tailnet, antes de la sesión: la credencial del runner no sirve para nada más.
- `apps/runner/` es lo que corre en la máquina (`compose.runner.yml`, `scripts/runner.sh`). Avisa cada 15 segundos; sin aviso durante 50, el tablero lo muestra sin conexión.
- Hay dos pausas, la del tablero y la de la máquina: ninguna quita la otra.

**Hecho (etapa 2: corridas de solo lectura),** apagado salvo con `RONIN_REMOTE_RUNS=on`.
- **Qué corridas:** las que declaran `remote` en su `PreparedTask` (el inventario y el foco de una exploración, y la review sin ejecutar el código), con un agente de Claude y sobre un commit que está en GitHub (`platform/agents/remote-run.ts`).
- **Dónde se separa:** en `ClaudeAgent`, justo antes de lanzar `claude`. La cuota, el registro de la corrida, sus pasos y sus errores siguen en el central; el runner solo recibe qué correr, nunca un comando.
- **Cómo se encuentran:** el proceso que espera la corrida (`platform/runners/remote.ts`) y la API, a la que llama la máquina, usan la tabla `runner_runs` (migración `0120`), una fila por corrida en curso y sin credenciales. La asigna el central, a un runner del workspace.
- **Las credenciales** se abren al entregar la corrida (`domains/runners/hand-over.ts`), después de comprobar otra vez que el repositorio es del workspace del runner.
- **En la máquina** (`apps/runner/run.ts`), cada corrida tiene su usuario, su clon y su carpeta de salida, que se borran al terminar. La credencial de git va en el entorno de git, nunca en el clon.
- **Si se pierde,** la corrida vuelve a empezar en el central: como solo lee, no puede dejar nada a medias. El runner se detiene cuando el central responde 410.

**Hecho (etapa 3: implementar un issue),** con el mismo interruptor.
- **Qué corridas:** `fix-issue` e `implement-slice`.
- **Las acciones** (`apps/runner/actions.ts`): `ronin-act` habla con un servidor local en la máquina (`platform/actions/loopback.ts`, el mismo del central). `services.*` se hace ahí; el resto va al central por la tabla `runner_run_calls` (migración `0122`), con un id que hace de una llamada repetida la misma.
- **El estado del clon** (`platform/runners/tree.ts`) viaja con cada acción, en un bundle de git: los commits, lo preparado y lo que está sin commitear. El central lo deja igual en el taller de la rama y ahí ejecuta la acción de siempre, con las mismas comprobaciones. Lo que queda al final también vuelve, para que una corrida cortada pueda seguir.
- **Los servicios** (`domains/runtime/compose-services.ts`) corren en un Docker propio del runner, con sus puertos reenviados a `localhost`. Los agentes no llegan a su socket.
- **Si se pierde,** el taller vuelve al commit del principio y la corrida empieza de nuevo en el central. No pueden quedar dos en la misma rama: sin su fila en `runner_runs`, el runner ya no puede pedir nada.

**Hecho (etapa 4: reparto).**
- `platform/runners/placement.ts` elige la máquina por el mayor de tres números: turnos en uso, CPU y memoria. La fila de `runner_runs` se crea con los runners bloqueados, así que dos corridas no toman el mismo turno.
- `workspaces.central_runs` (migración `0123`) dice cuánto se usa el nodo central: `any`, `busy` (lo que viene) o `never`. Con `never`, el proceso de la corrida espera un runner libre.
- Un runner que no pudo empezar una corrida no la vuelve a recibir. Uno que la dejó a medias, solo con `never`.

**Hecho (etapa 5: talleres).**
- **El taller de una rama se queda en el central** y lo que viaja es su estado: cada corrida puede ir a una máquina distinta. Por eso los chats, las previews y la edición en vivo siguen en el central, con los archivos al día.
- **Qué corridas se suman:** los arreglos de una review o del CI, la review interna, los spikes y las que retoman una sesión o lo que dejó una corrida cortada.
- **El principio** (`RemoteWork.start`) es el clon entero, como en cada acción: con commits que GitHub todavía no tiene y con lo que está sin commitear. Si el runner se pierde, el taller vuelve a ese estado.
- **La sesión del agente** (`platform/runners/session.ts`) va y vuelve comprimida, con la ruta del clon cambiada en cada lado. Lo que el agente pensó no se toca, porque va firmado. Una de más de 8 MB comprimida no viaja, y la corrida sigue en el central.

**Queda en el central:** los chats, las previews y las corridas que trabajan sobre una aplicación levantada.

**Lo que #235 respeta para no cerrarle la puerta:**
- nada del dominio supone que el código, los procesos o los archivos están en la misma máquina: todo pasa por `Host`;
- los trabajos son leases que cualquier ejecutor puede tomar y devolver;
- el runner local es un runner más del registro, no un caso especial.

## Etapas

Las de [#235](https://github.com/Oskr814/ronin/issues/235). Cada una deja ronin funcionando:

| # | Etapa | Depende de |
|---|---|---|
| 0 | Este documento | — |
| 1 | Medir | — |
| 2 | Postgres y repositorios, un módulo por vez | — |
| 3 | Cola de trabajos, planificador y runner local | 2 |
| 4 | `Host` con `LocalHost` | — (puede ir en paralelo con 2 y 3) |
| 5 | Docker, `ronin init`, respaldos y recuperación | 3 y 4 |
| 6 | API con contratos (Hono) | 2 |
| 7 | Frontend (Vite, React): portal y después el tablero | 6 |

**Mientras dura la migración:** ronin sigue corriendo en la máquina de siempre con su despliegue actual (`pnpm build` y reinicio). Recién en la etapa 5 pasa a Compose, con una ventana corta y anunciada: la imagen, el compose y los respaldos ya están; falta el paso de la instalación (ver «Docker»).

## Riesgos

- **Una migración de datos a medias.** Cada módulo se importa con un script idempotente, se compara contra los archivos y los archivos se conservan hasta la etapa siguiente.
- **El planificador dentro del servidor:** un fallo en un flujo no puede tirar la API. Los trabajos corren en procesos hijos y el planificador captura y anota sus errores, como hoy el tick.
- **Docker-in-Docker:** cuesta algo de rendimiento y disco. Si una app de prueba no anda adentro, la alternativa es Sysbox, o el socket del host como excepción documentada.
- **Credenciales de Claude en un volumen:** el volumen `ronin-claude` es tan sensible como el `.env`. Ni se respalda en claro ni se comparte entre instalaciones: cada una hace su `claude login`.
