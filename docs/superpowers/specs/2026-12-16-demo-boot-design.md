# El tablero con integraciones falsas y datos inventados (#1018)

## Para qué

Que ronin pueda levantar **su propio tablero** sin tokens, sin servicios reales y sin datos de nadie, y **recorrer sus flujos completos** sobre él: delegar un issue y verlo llegar a un pull request abierto, revisado y mergeado; comentar; aprobar un spec.

El fin es una tarea programada (después, sobre #961) en la que un agente de verdad (Claude con Playwright) recorre ese tablero, prueba los flujos y propone o hace mejoras a ronin. Como todo lo que ve es inventado, lo que escriba en el repositorio público de ronin no puede filtrar nada; hoy la revisión semanal de #739 deja los cambios a ronin para copiarlos a mano justamente por eso.

De paso sirve para desarrollar el tablero en local, sacar las capturas de la documentación y tener una base para tests de punta a punta.

## Objetivos

- Un comando levanta ronin completo (tablero, servidor, planificador, runner y jobs) contra integraciones falsas, con datos inventados, y vuelve al mismo estado inicial en cada arranque.
- Los flujos corren de punta a punta (delegar, plan, pull request, review, ajustes y merge; los comentarios; las conversaciones del spec y del compañero): lo que una persona hace en el tablero dispara el tick y los jobs, los agentes de adentro responden, el código se clona, se commitea y se pushea, y el resultado se ve en el tablero.
- Abrirlo como una preview de ronin (un `ronin.app.json`), para que la tarea programada lo levante en su taller, va en un paso posterior sobre el mismo arranque.
- Sin costo: los agentes de adentro no gastan cuota.

## Fuera de alcance

- La tarea programada que recorre el tablero (va sobre #961, después).
- El portal.
- Los flujos que necesitan Docker: las previews de un pull request, los prototipos y las reproducciones de un error. Abierta como preview, la demo ya corre dentro del Docker de ronin, y levantar previews desde ahí es un Docker anidado que se resuelve aparte. Van en una segunda versión sobre el mismo arranque (decidido por el usuario).
- Linear y JIRA: la primera versión es GitHub para issues y código.
- Probar la calidad de los agentes o de los prompts (ver «Agente real», abajo).

## Lo que no puede pasar

- **Que toque algo real:** ni la instalación en vivo, ni GitHub, ni una cuenta de Claude o Codex, ni un correo. Si el arranque encuentra un token o una credencial real en su entorno, no arranca.
- **Que comparta algo con la instalación en vivo:** proyecto de compose, base, volúmenes y puertos propios.
- **Datos reales en la semilla:** todo inventado, con los marcadores de `AGENTS.md` (`northwind/shoppingcart`, `persona@gmail.com`).
- **Un ronin distinto del de producción:** el arranque cambia solo hacia dónde apuntan las integraciones y quién responde por los agentes. Los flujos, el tablero y los jobs son el mismo código. Un `if (demo)` dentro de un flujo es una señal de que algo está mal.

## Cómo es hoy

- **Integraciones falsas en memoria** (`src/platform/integrations/fakes/`): código, issues, agente (`FakeAgent`, con respuestas guionadas) y avisos. Las usan los tests de contrato; el registro (`registry/registry.ts`) no las resuelve: solo conoce `github`, `linear`, `jira`, `claude` y `codex`.
- **Un GitHub simulado por HTTP** (`src/platform/integrations/github/simulator/`): REST y GraphQL, para que el adaptador real de GitHub hable con él como con `api.github.com` (`GithubClient` acepta `baseUrl`). Tiene issues, comentarios, labels, pull requests, reviews, comentarios de review, merge y checks. No tiene contenidos, compare ni los archivos de un pull request, y no sirve git.
- **Git va directo a `github.com`:** `src/platform/git/clone.ts` clona `https://github.com/<repo>.git`, y los pushes van a `origin`.
- **Varios procesos:** el servidor, el runner y cada job en su propio proceso. Un mundo falso en memoria no se comparte entre ellos.

## Enfoques considerados

- **A. Solo los datos sembrados.** Las pantallas se ven, las acciones que escriben no hacen nada. Barato, pero no sirve: ronin no podría probar flujos. Descartado por el usuario.
- **B. Las acciones contra integraciones falsas, sin agentes.** Las acciones escriben, pero el trabajo queda en cola y no avanza. Descartado por el usuario por la misma razón: un flujo que se corta en el agente no es un flujo completo.
- **C. Flujos completos con agentes guionados (el elegido).** Corren el tick, el runner y los jobs; los agentes de adentro responden con resultados preparados (un plan, un cambio con su diff, una review) que escriben de verdad en el taller, y ronin commitea y pushea a un repositorio git local que hace de GitHub. Sin tokens, determinista y rápido.
- **D. Flujos completos con agentes reales.** Como C, pero Claude o Codex implementan de verdad. Prueba los prompts, pero gasta cuota y no es repetible. Queda como opción posterior sobre el mismo arranque (ver «Agente real»).
- **E. Usar el entorno de prueba (#507).** Ya tiene GitHub real, un repositorio de juguete y agentes reales, pero pide tokens y servicios reales y no se levanta como preview. Descartado.

## El diseño

### Las piezas

```
compose.demo.yml  (proyecto ronin-demo)
  postgres    base propia, sin volumen: cada arranque empieza vacía
  github-sim  el GitHub simulado por HTTP + git por HTTP (git http-backend)
              sobre repositorios bare en su propio directorio
  ronin       el server en un solo contenedor: tablero, planificador, runner y jobs
```

### 1. El GitHub simulado, con código de verdad (decisión de diseño de Claude)

El código y los issues van por el **adaptador real de GitHub** apuntado al simulador, no por las integraciones falsas en memoria. Razones:

- El simulador ya es un servicio HTTP: el servidor, el runner y los jobs lo comparten sin más.
- Ejercita el adaptador de producción, y el tablero muestra el vocabulario de GitHub, como en producción.

Lo que le falta al simulador:

- **Servir git:** los repositorios del simulador son repositorios bare en disco, servidos por `git http-backend` en el mismo servidor (`<sim>/git/<owner>/<repo>.git`). Sin autenticación: el simulador solo se publica en `127.0.0.1`, y en el contenedor de la demo git llega a él por `insteadOf`.
- **Leer el código del repositorio bare:** las ramas y sus heads, los commits, los contenidos de un archivo, el compare entre dos commits y los archivos de un pull request salen de git, no de memoria. Un push a una rama actualiza el pull request que la tiene como head (como en GitHub): `synchronize`, sus checks y la lista de commits.
- **Los checks:** al recibir un push, el simulador marca un check guionado (verde por defecto), para que los flujos que esperan el CI avancen.
- **Lo que haga falta de la API** para los flujos que se prueban: se agrega cuando un flujo lo pide, con su test en el simulador.

El estado del simulador (issues, pull requests, reviews) vive en su proceso y se pierde al reiniciarlo, como la base: el arranque siempre siembra de cero.

### 2. Hacia dónde apunta GitHub

- GitHub tiene dos direcciones por **instalación**, no por conexión (`RONIN_GITHUB_API_URL` y `RONIN_GITHUB_WEB_URL`), por defecto las de GitHub: la de la API (la que usa el servidor; en la demo, el nombre del simulador dentro del compose) y la **web** (la que abre una persona en su navegador; en la demo, el puerto del simulador publicado en `127.0.0.1`). No hay un caso con dos GitHub en la misma instalación. Git no cambia de código: en el contenedor de la demo, `url.<simulador>.insteadOf https://github.com/` en `/etc/gitconfig` lo redirige, y `clone.ts` sigue armando `https://github.com/...`.
- Los links del tablero salen de la dirección web que da el snapshot (`githubWeb`), no de `https://github.com/...` escrito en el navegador (hoy en `Head.tsx`, `model.tsx`, `KeptChanges.tsx`, `md.ts` y otros).
- El simulador contesta en esa dirección una página mínima por issue, pull request, commit y archivo (título, estado, texto), para que un link no lleve a un error. (Decisión de Claude.)
- En producción nada cambia.

### 3. Los agentes de adentro (decisión de diseño de Claude, tras la revisión)

No es una integración nueva: el workspace de la demo tiene una conexión de **Claude** como cualquier otro, y lo que cambia es el comando. El compose de la demo pone `CLAUDE_COMMAND` en un **`claude` guionado**, que crece del que ya usan los tests (`src/platform/integrations/claude/simulator/fake-claude.ts`). Razones:

- Los agentes actúan llamando a `ronin-act` (`pr.create`, `git.push`, `issue.comment`, `result.report`…; `src/platform/actions/executors.ts`), y el servidor de acciones solo le contesta al proceso del agente y a sus hijos (`src/platform/actions/peer.ts`). Un comando de verdad que corre como ese proceso hace lo mismo que hace Claude: escribe archivos en el taller y llama a `ronin-act`. Así se prueban también las acciones.
- `repoAgent()` (`src/platform/agents/repo-agent.ts`) sigue eligiendo Claude como siempre: no hay un `if (demo)` en ningún flujo ni un tipo de agente que se pueda crear en la instalación en vivo. Lo que lo hace guionado es una variable que solo pone `compose.demo.yml`.
- Las conversaciones en vivo (el spec, el compañero de un pull request) van por el mismo comando en su modo de stream (`--input-format stream-json`), que el `claude` guionado contesta turno por turno.

El guion: por tipo de tarea (se lee del prompt o de las variables de la corrida), qué archivos escribir, qué acciones llamar y qué imprimir, con un default razonable para cada tarea sin entrada. No llama a ninguna API ni gasta cuota.

### 4. Los avisos

Los correos y avisos no salen: van a un buzón de la demo (un archivo o una tabla), que el tablero no necesita mostrar. Sirve para que la tarea programada verifique que un aviso se mandó.

### 5. La semilla

- Un JSON inventado describe el mundo: el workspace, el repositorio de ejemplo (`northwind/shoppingcart`, con algunos archivos), issues en varios estados, un spec con slices, una exploración, pull requests de ronin con diff, reviews e hilos, y las cuentas.
- Se siembra **por los caminos de siempre**, no escribiendo tablas a mano. Lo que existe en GitHub sin ser de ronin (issues, comentarios, pull requests de personas) se crea en el simulador y en el repositorio bare, y ronin lo trae con su ingesta. Lo que es trabajo de ronin (un issue en progreso, su pull request con review e hilos, un spec con slices) se siembra **corriendo los flujos**: la semilla delega, comenta y aprueba por la API del tablero, y el `claude` guionado hace el resto. Tarda más que escribir tablas, pero no se rompe cuando cambia el modelo y de paso prueba los flujos en cada arranque. (Decisión de Claude.)
- Lo que ronin crea solo (una exploración) se crea con las funciones de su dominio.
- Lo que no tenga camino todavía queda fuera de la primera versión, anotado en el JSON.

### 6. Las cuentas

Un administrador y uno de solo lectura, con contraseñas fijas de demo, impresas al arrancar.

### 7. El arranque

- `pnpm demo` levanta `compose.demo.yml` (proyecto `ronin-demo`, puertos propios en `127.0.0.1`: el tablero en el 3970 y el simulador en el 3971, o los de `RONIN_DEMO_PORT` y `RONIN_DEMO_SIM_PORT`), espera a que estén arriba, siembra e imprime la URL y las cuentas. `pnpm demo down` lo baja.
- Abrirla como preview de ronin, con un `ronin.app.json` en la raíz, va en un paso posterior: `scripts/demo.sh` levanta siempre el mismo proyecto de compose (`ronin-demo`), y una preview necesita uno propio, con sus puertos.
- Al arrancar, si el entorno trae un token de GitHub, de Claude o de Codex, o una URL de base que no es la de su `postgres`, no arranca y dice por qué.

### 8. Agente real (después)

La conexión de agente de la demo puede ser Claude o Codex con una cuenta de verdad, en vez del `claude` guionado: los flujos son los mismos, y se prueban los prompts. No es parte de esta primera versión; el diseño solo no lo cierra.

### 9. Quién revisa y quién mergea

Como en producción: ronin revisa con su agente (guionado), los checks salen del simulador, y una persona aprueba y mergea desde el tablero. La tarea programada hace de esa persona.

## Cómo se prueba

- Tests del simulador para lo nuevo (git, contenidos, compare, archivos del pull request, el push que actualiza un pull request).
- Un test de punta a punta del arranque: siembra, delega un issue desde la API del tablero y espera a que su pull request quede abierto con el diff del guion.
- A mano: `pnpm demo`, entrar al tablero, delegar un issue y ver el flujo hasta el merge.

## Documentación

- *Contribuir*: cómo levantar el tablero sin integraciones reales y para qué sirve.
- `docs/DESIGN.md`: el `claude` guionado y el simulador con git, en lo que corresponda.

## Lo que decide quien lo construye

- Cómo se parte en pull requests (el simulador con git, las URL de la conexión, el agente guionado y el arranque con la semilla parecen cuatro).
- El formato del guion y del JSON de la semilla.
- Qué endpoints le faltan al simulador, según los flujos que se prueben primero.
- Dónde vive el buzón de los avisos.
