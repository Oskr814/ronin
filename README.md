# ronin

> *Del japonés 浪人 (rōnin): samurai sin señor, que actúa por su propio juicio.*

Orquestación de agentes autónomos (Claude Code) para desarrollo dirigido por specs. Le asignás un spec o un issue en GitHub y ronin lo trocea en PRs chicos y apilados, corre los tests, pide review, responde a los comentarios y escala a un humano solo cuando se bloquea de verdad.

📖 **Documentación completa en el [sitio](https://oskr814.github.io/ronin/).**

## Cómo se le pide algo

Todo se pide desde el tablero, con el menú *Acciones* de cada ficha y las decisiones de sus pull requests: ajustar un pull request, atender sus comentarios, levantar una preview, activar el auto-merge, resolver conflictos, investigar un issue (spike), prototiparlo, explorarlo o pedir su spec. ronin no lee menciones ni comandos en los comentarios de GitHub.

**Asignarle trabajo:**
- **Issue:** *Delegar a ronin* en el tablero, o asignárselo a `ronin-agent` con el picker de Assignees.
- **Spec:** *Pedir un spec* en el tablero, o un PR draft con el `.md` en `docs/ronin/specs/`, asignado a `ronin-agent`. Cuando se marca *ready for review*, arranca.

Detalle de cada pedido: [Acciones del tablero](https://oskr814.github.io/ronin/referencia/acciones/).

**Exploración y propuestas de mejora** ([`docs/DESIGN.md` §11](docs/DESIGN.md)): con un `ronin.app.json` en el repo del producto, ronin levanta la app, la usa como cada rol y propone mejoras con capturas del antes y del después (en la rama huérfana `ronin/evidence` del repo del producto). Las propuestas van a un PR de exploración (`ronin/exploration/<fecha>`), listo para revisar apenas termina cada corrida; mientras siga abierto, las corridas siguientes se suman a él. Comentando en una ficha (en GitHub, o desde la pestaña *Fichas* del tablero) puedes rechazarla, pedir que la corrija (incluso rehacer la captura del después, que reemplaza a la anterior) o pedir un issue aparte. Dentro de un hilo, ronin solo atiende las respuestas que lo mencionan (`@ronin-agent`): son la revisión de la ficha, no un pedido aparte, y siempre lee lo que ya se habló sobre esa ficha; al aprobar y mergear, abre un issue por cada propuesta que quedó en pie y la próxima corrida abre un PR nuevo. Las apps listadas en `explore` de la configuración de cada repo (Ajustes) se exploran solas de noche (en la ventana de Ajustes → Exploración, 01:00-06:00 por defecto), o cuando lo pidas con *Explorar ahora* desde su página del tablero.

**Tablero** ([`docs/DESIGN.md` §15](docs/DESIGN.md)): una página que se ve solo por la tailnet y pide entrar con GitHub. Muestra:
- la ficha de cada issue o PR: su descripción, sus comentarios y lo que hicieron los agentes;
- en un PR, sus archivos para revisarlo como en "Files changed": comentarios por línea, sugerencias, "Visto" y la revisión con Comentar, Aprobar o Pedir cambios (la revisión pendiente es la de GitHub);
- en un PR de ronin, su descripción por secciones (qué se pidió, qué cambió, cómo se verificó, sus decisiones propias y lo que dejó fuera) y, en el encabezado, las tres decisiones: *Aprobar y mergear*, *Pedir un ajuste* (con los comentarios de línea, si hay) o *Cerrar*, con los atajos `A`, `P` y `X`; `?` muestra todos los atajos del teclado;
- en *Exploraciones*, cada app que ronin explora: las fichas de su PR para revisarlas (el antes y el después lado a lado, la propuesta y su hilo, para rechazar, pedir cambios o aprobar), sus corridas con el transcript de cada agente, su inventario con lo que ya se exploró, y *Explorar ahora* para lanzar una corrida sin esperar a la noche (por defecto, cuenta como la de esa noche);
- qué agentes están corriendo, con su transcript en vivo;
- los issues de ronin y los que trabajó hace poco, cada uno con sus PRs; buscando, cualquier issue abierto (por título, número, `ENG-n` o número de PR), y *Abrir #N* para lo que no está en la lista;
- en *Pedidos del portal*, los pendientes primero (los cerrados, en *Cerrados* o *Todos*) y la ficha de cada pedido, con su issue y su PR en la pestaña *Issue y PR*;
- qué issues esperan a alguien y por qué;
- cómo va cada stack de partes, con sus checks;
- las previews arriba;
- el uso de cada cuenta de Claude;
- en *Hoy*: los totales del día con su semana, lo que necesita tu atención (bloqueados, PRs que esperan review, exploración, previews) y las corridas de las últimas 12 horas;
- en *Despliegues*, para administradores y para quien tenga permiso de desplegar ese repo: lo mergeado sin desplegar de cada repo y sus últimos releases con su workflow. *Nuevo despliegue* publica un release de GitHub con el tag que escribas, con todo o solo con los PRs que elijas (ronin prueba antes que se apliquen limpio), y el workflow del repo hace el resto;
- con una API key de Linear en el repo, el proyecto y el ciclo de cada issue, un filtro por ciclo o proyecto, y en *Hoy* el ciclo actual con su avance. Con la key, el tick además toma primero los issues del ciclo.

Desde la ficha se le pide todo a ronin: resolver conflictos, levantar o bajar la preview, el auto-merge, o responder y destrabar un issue. Al aprobar cualquier PR desde la revisión, otra casilla, marcada por defecto, le activa el auto-merge. El botón **+** de cada repo crea un issue nuevo y, si quieres, se lo delega a ronin o le pide un spike o un spec; con Linear, también eliges su proyecto y su ciclo. El login pide el permiso `repo` de GitHub: lo que es de GitHub (aprobar, comentar, cerrar) queda a tu nombre, y lo que se le pide a ronin queda en ronin. Los administradores ven todos los repos; cualquier otra persona ve los repos en los que puede gestionar issues (triage o más) en GitHub, consultado con su propia sesión.

**Ajustes** ([`docs/DESIGN.md` §19](docs/DESIGN.md)): el engranaje del tablero. Cada persona pone su nombre, su correo y quién es en Linear, y elige qué correos de ronin le llegan de cada repo. Los administradores manejan ahí a los usuarios (el equipo, con su rol y lo que puede hacer en cada repo, y las cuentas del portal), los repos (su configuración, en la base) y lo que antes solo se cambiaba en `.env` (agentes, exploración, previews), sin reiniciar; cada cambio queda en un registro. Los secretos, rutas y puertos se siguen cambiando en `.env`, y `DASHBOARD_ADMINS` queda como administradores de respaldo.

**Reuniones** ([`docs/DESIGN.md` §17](docs/DESIGN.md)): en el tablero se suben las notas de una reunión (PDF, Word, texto o pegadas) y ronin propone el trabajo que sale de ellas.
- **ronin las lee** contra los issues abiertos, los proyectos y ciclos de Linear, lo que propusieron otras reuniones y el código. Propone proyectos nuevos de Linear con sus issues, issues y comentarios en issues que ya existen. Cada propuesta cita las líneas de las notas que la justifican, y lo que descarta lleva su motivo.
- **Nada se crea hasta que alguien lo apruebe** en la ficha de la reunión, donde puede marcar, desmarcar y editar cada propuesta. Los issues y los comentarios se crean en GitHub a nombre de quien aprueba, y los proyectos en Linear con la key del repo.
- **Correo:** el equipo del repo recibe uno cuando hay algo que revisar. Las notas quedan en el runner, nunca en GitHub.

**Portal de pedidos** ([`docs/DESIGN.md` §16](docs/DESIGN.md)): en una URL pública propia (`PORTAL_URL`), la gente que usa las aplicaciones pide ajustes chicos sin cuenta de GitHub. Entra con email y contraseña, elige la aplicación (las que le habilitaron) y le cuenta a ronin qué necesita, con texto y capturas.
- **ronin lee el pedido y revisa el código.** Puede hacer una pregunta, responder (cuando no hay nada que cambiar) o decidir si es un ajuste chico, un error o algo para el equipo.
- **Ajuste chico:** le muestra un prototipo con el antes y el después, armado sobre la app levantada, y la persona lo aprueba, pide un ajuste (hasta 3 prototipos) o dice que no le sirve.
- **Aprobado:** ronin abre un issue asignado a sí mismo, hace el cambio en un PR con `ronin:auto-merge` y avisa al equipo. El PR se mergea cuando un dev lo aprueba y CI pasa, y la persona recibe "Listo, sale en la próxima actualización". Cuando el release que lo lleva termina de desplegarse, recibe "Ya está en la aplicación".
- **Un error:** ronin lo reproduce en una copia de la app, con un test que falla por ese error. Si el arreglo es pequeño y el test pasa a verde, lo corrige él en un PR como uno aprobado, sin que la persona apruebe nada. Si no, o si no lo pudo reproducir, va al equipo con lo que encontró.
- **Grande, o "no me sirve":** va al equipo en un issue con label `ronin:portal`, y la persona recibe un correo cuando se cierra.
- **Cuentas:** las crean los administradores del tablero, en la página *Portal de pedidos*, con las aplicaciones de cada persona. Las aplicaciones salen del bloque `portal` de cada repo, en su configuración (Ajustes).
- **Correos:** salen de la cuenta de `GMAIL_USER`.

## Operar un runner

- [Setup](https://oskr814.github.io/ronin/operar/instalacion/): instalación, cuenta de GitHub, cron
- [Webhooks](https://oskr814.github.io/ronin/operar/servidor/): el servidor de ronin (`pnpm server:setup`), para reaccionar al instante en vez de esperar al próximo tick
- [Tablero](https://oskr814.github.io/ronin/operar/tablero/): activarlo y entrar desde la tailnet
- [Changelog](https://oskr814.github.io/ronin/operar/changelog/): publicación automática de releases
- [Bloqueos](https://oskr814.github.io/ronin/referencia/bloqueos/): cuándo ronin se detiene y avisa por email
- Portal de pedidos: `PORTAL_URL` y `PORTAL_SESSION_SECRET` en `.env`, y el bloque `portal` en la configuración del repositorio (Ajustes) ([`docs/DESIGN.md` §16.9](docs/DESIGN.md))
- Despliegues: el bloque `deploy` en la configuración del repositorio (Ajustes), el evento `workflow_run` en los webhooks (`scripts/init-webhooks.sh`) ([`docs/DESIGN.md` §18.8](docs/DESIGN.md))
- Ajustes: nada que configurar; `SETTINGS_DATA_DIR` (por defecto `settings-data/`) guarda lo que se cambia en el tablero, el equipo y el registro: respaldarlo ([`docs/DESIGN.md` §19.10](docs/DESIGN.md))
- Reuniones: `MEETINGS_DATA_DIR` en `.env` (respaldarlo), y la key de Linear del repo para los proyectos ([`docs/DESIGN.md` §17.7](docs/DESIGN.md))

## Desarrollo

```bash
pnpm install
pnpm test    # levanta un Postgres descartable para las pruebas (Docker)
pnpm format  # Prettier sobre los archivos que cambia la rama; el CI lo revisa en cada PR
pnpm build   # el cron corre dist/, así que hay que reconstruir después de cada cambio
pnpm server  # el servidor de ronin sin compilar: webhooks y, con su .env, el tablero
pnpm browsers:install          # una vez por runner: navegadores para la exploración
pnpm app smoke --repo <owner/name> --app <app>   # levanta la app, entra con cada rol y saca capturas
pnpm explore run --repo <owner/name> --app <app> # una corrida de exploración local, sin tocar GitHub
```

La arquitectura y las decisiones de diseño están en [`docs/DESIGN.md`](docs/DESIGN.md), y el criterio de bloqueo en [`docs/BLOCKING.md`](docs/BLOCKING.md). Los features más viejos tienen además su documento de diseño en [`docs/superpowers/specs/`](docs/superpowers/specs/); los nuevos se documentan directo en `DESIGN.md`.

## Licencia

[GPL-3.0](LICENSE): se puede usar, cambiar y redistribuir, y quien redistribuya ronin o una versión cambiada tiene que hacerlo con la misma licencia y su código.
