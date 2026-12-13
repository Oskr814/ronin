# Criterio de bloqueo

"Bloqueado" significa **el agente no puede seguir sin una decisión humana**. Es distinto de "esperando" — un PR esperando review o un CI corriendo no son bloqueos, son parte normal del ciclo y no generan notificación.

## Dispara `ronin:blocked` + email

Los límites se cuentan por PR (en el modelo propio, los intentos del cambio de cada PR desde #501; antes, el label `ronin:attempts-N`), salvo el de CI pendiente y las firmas de falla, que viven en `.ronin-state.json`, y se configuran en `.env`; entre paréntesis, el valor por defecto.

- **E2E fallando persistentemente**: ronin distingue entre un `fix-e2e` que no cambió nada y uno que avanzó. Para eso, a cada falla de los checks le saca una firma (`src/platform/agents/failure-signature.ts`): las anotaciones `##[error]` del log del job y los tests que fallan, normalizados para que números, duraciones y hashes no cuenten. Bloquea en dos casos:
  - **La misma falla se repite**: la misma firma aparece más de 2 veces en el PR. Se cuenta aunque el CI haya pasado en el medio, y el email dice qué falla.
  - **No converge**: cada intento falla distinto, pero el PR llega a 5 intentos.

  Solo cuenta un intento que llegó a correr: sin cuota de Claude, `fix-e2e` no cuenta el intento ni la firma, y si la cuota se acaba en la corrida, los descuenta. Si no puede leer los checks, cuenta solo los intentos contra el límite de 2, como antes. Las firmas viven en `.ronin-state.json`: si se pierden, ronin solo tiene más paciencia, porque el tope duro sigue en el label.
- **CI que nunca termina**: el PR sigue con checks pendientes (sin reportar, o todavía corriendo) durante 60 ticks, unas 5 h con el cron cada 5 minutos. Es la red de seguridad contra un workflow que nunca dispara; un CI que solo tarda no llega a esto. Un repo sin CI (ningún workflow de GitHub Actions) tampoco: ver abajo.
- **Stack sin retarget**: el PR del fondo del stack sigue apuntando a una rama que no es la raíz después de 3 ticks.
- **Excepciones repetidas**: procesar un issue falla con un error no manejado más de 3 veces seguidas: un tick que lo procesa sin errores vuelve el contador a cero. Un error pasajero de GitHub o de la red (un 5xx, 429 o 499 de la API, un timeout, una conexión cortada) no cuenta: se reintenta en el tick siguiente. Un error al tomar un spec o un issue asignado bloquea en el momento. Una entrada de Novedades que no se pudo escribir solo manda el email, sin label: se intenta una vez más, y si vuelve a fallar, la actualización se anuncia igual, con los pedidos que trajo.
- **Plan vacío**: el trabajo no tiene ninguna tarea, porque el plan nunca llegó a dejarlas. Si es el issue de un spec (su cuerpo enlaza el spec), ronin vuelve a correr el plan en vez de bloquear: es lo que deja un plan que la cuota cortó.
- **Slices huérfanas**: quedan slices sin mergear pero ningún PR abierto (normalmente, un PR se cerró sin mergear), así que nada va a avanzar solo.
- **Falta información** (`RONIN_STATUS: needs-info`): un issue asignado directamente no tiene contexto suficiente para actuar sin adivinar, o una slice de un plan se detuvo por algo que solo puede resolver una persona (por ejemplo, GitHub rechazó subir un cambio a `.github/workflows/` porque el token no tiene el permiso `workflow`, #972). Hasta **Destrabar**, el tick no vuelve a lanzar esa slice. El agente comenta en el issue qué necesita, con las preguntas en una sección `## Preguntas` (numeradas, cada una con sus respuestas sugeridas en un `<!-- ronin:opciones [...] -->` oculto, el formato de las preguntas de un pull request, #660), el issue queda en `ronin:blocked` y el email avisa que lo que falta está en el issue. Si el agente se detuvo sin comentar (por ejemplo, porque GitHub rechazó la subida), ronin deja en el issue (en GitHub o en su tracker) lo que el agente reportó, para que siempre haya algo que leer y responder. Se responden comentando en el issue. Lo mismo con un `/spec` que necesita información, que se vuelve a pedir una vez respondido.

## NO dispara bloqueo (estado normal, sin notificación)

- PR abierto esperando review/approval humano — el humano ya sabe que tiene PRs pendientes, no hace falta avisarle de nuevo.
- PR aprobado y en verde esperando que un humano lo mergee.
- CI corriendo o en cola.
- Un repo sin CI: sin ningún workflow de GitHub Actions, un PR sin checks cuenta como en verde, para el planificador (la review interna, el bloqueo) y para el auto-merge. ronin lo lee de `GET /repos/{repo}/actions/workflows` solo cuando un PR no tiene checks, como mucho cada 10 minutos; si no lo puede leer, espera los checks como siempre. Un CI de afuera (que solo pone estados en el commit) cuenta en cuanto reporta; antes, en un repo sin workflows, el PR ya se da por en verde.
- Comentarios de review mecánicos/accionables (el agente los resuelve y sigue).
- Una cuenta del agente sin sesión (#921) — tampoco bloquea: el token o el login venció, se revocó o falta. Se trata como la cuota agotada (`reason: 'login'` en el registro de cuotas, `platform/agents/agent-login.ts`): no arranca nada de la cuenta, no gasta intentos, el tablero dice cómo volver a iniciar la sesión y se avisa una vez por correo a quien recibe los bloqueos. ronin vuelve a probar cada 30 minutos; la primera corrida que funciona, un token nuevo de Claude o `connections signed-in` la liberan.
- Cuota del agente agotada — nunca bloquea. Antes de lanzar, ronin pregunta si la cuenta del repo tiene cuota: si no, la tarea no arranca, no gasta un intento y espera hasta el reset, que el tablero y el estado del PR muestran. Si la cuota se acaba a mitad de una corrida (`AgentQuotaError`), pasa lo mismo, y la corrida siguiente sigue en el taller desde donde quedó la cortada (#950, `docs/DESIGN.md`, el taller de un PR). Solo cuenta lo que dice Claude Code, no el texto del agente (`docs/DESIGN.md` §15.6 y §15.6.1). Con el modelo propio (`"model": { "write": true }`, #501), el trabajo queda con un bloqueo `quota_exhausted` solo en el modelo, que se resuelve solo cuando vuelve la cuota. En GitHub no cambia nada: ni `ronin:blocked` ni aviso.
- Límite de la API de GitHub agotado (403 «API rate limit exceeded», o `RATE_LIMITED` en GraphQL) — es un error pasajero de GitHub, como un 5xx: un paso de un issue que choca con él no gasta un intento (`isTransientGhError`), y mientras dure el tick del repo no recorre nada.
- Un trabajo pausado (#973): una persona lo pausó desde el tablero (**Pausar**), con un motivo opcional. ronin no empieza nada de él ni cuenta intentos (el planificador espera con motivo `paused`) hasta **Reanudar**. No es un bloqueo ni se avisa: si además está bloqueado, Destrabar cierra el bloqueo y el trabajo sigue pausado.
- CI que falló solo porque el repo se quedó sin minutos de Actions (los jobs que GitHub no llegó a correr): no cuenta como falla ni dispara `fix-e2e`. ronin espera a que el repositorio tenga minutos otra vez.

## Contenido de la notificación

Cuando se dispara un bloqueo, el email (`src/platform/notify/notifier.ts`) va a quien eligió *Bloqueos* de ese repo en Ajustes → Notificaciones del tablero, o a `NOTIFY_TO` si nadie (`docs/DESIGN.md` §19.5), e incluye:

- Link al issue de tracking y, si aplica, al PR afectado
- El motivo concreto (una de las categorías de arriba), en una oración
- Cuando lo hay, un fragmento relevante (p. ej. cuántos intentos lleva el PR contra qué límite), no el log completo

En modo personal (`RONIN_MODE=personal`, #503) el correo es opcional: sin `GMAIL_USER` no sale ninguno, y el bloqueo se ve en el tablero.

El label `ronin:blocked` y el email salen juntos. El motivo queda en el email, en el log del tick y en el estado local del runner, desde donde lo muestra el tablero mientras el issue siga bloqueado (`docs/DESIGN.md` §15.7). El supervisor no llena todavía la sección "Blocker" del issue de tracking (`templates/tracking-issue.md`). Para retomar, un humano resuelve lo que falta y vuelve a pasar el issue a `ronin:in-progress`, a mano (ronin lo retoma en cuanto llega el webhook del label) o desde el tablero con *Destrabar*, en la franja del bloqueo de cualquier pestaña, con una respuesta opcional (`docs/DESIGN.md` §15.11), o respondiendo las preguntas que el tablero muestra bajo la cabecera, que destraba con las respuestas en un paso (#661). Con los labels como reflejo del modelo (`"model": { "reflect": true }`, #501) el bloqueo vive en el modelo: sacar `ronin:blocked` a mano lo resuelve en el tick siguiente, y ronin vuelve a poner el label del estado; poner `ronin:blocked` a mano bloquea el issue. Un issue que se cierra afuera mientras está en curso deja de atenderse, y cuando no le queda un PR abierto termina como *done*, o como descartado si se cerró como *not planned*.
