# El modelo de amenazas de ronin

Este documento es el modelo de amenazas del sistema de hoy, hecho en el hito S1 ([#513](https://github.com/Oskr814/ronin/issues/513), parte de [#502](https://github.com/Oskr814/ronin/issues/502)). Cuenta quién cruza cada frontera de confianza, qué se protege y cómo, y qué riesgos se aceptan a sabiendas.

**Lo que todavía no está resuelto no está acá.** Este repo es público, así que cada hueco abierto vive en un repo privado, con su escenario, su evidencia y su prioridad, hasta que se arregla. Cuando se arregla, lo que lo cubre se suma a este documento en el mismo PR, contado sin detalles que sirvan para atacar una instalación vieja.

Las prioridades de los huecos siguen el roadmap ([#506](https://github.com/Oskr814/ronin/issues/506)): **crítico** se arregla en S2, antes de construir encima; **importante**, en S4; **menor** queda para después del lanzamiento.

## 1. Qué se protege

- Los tokens de GitHub: el de la cuenta de ronin, los de la GitHub App y el de cada persona que entra al tablero.
- Las cuentas de Claude y las keys de API.
- El `.env` y los respaldos.
- El código y los datos de los repos de producto, y lo que los clientes cuentan en el portal o en una reunión.
- Las previews, con sus datos.
- La base de ronin, que con [`INTEGRATIONS.md`](INTEGRATIONS.md) pasa a ser irremplazable.

## 2. Quién está del otro lado

| Actor | Qué puede hacer, por diseño |
|---|---|
| Una persona del equipo | Entra al tablero por la tailnet con su cuenta de GitHub y hace lo que su permiso en el repo y en el equipo le dejan |
| Quien pide por el portal | Tiene una cuenta que crea un admin. Ve y sigue solo sus pedidos |
| Quien escribe en un issue o un PR de un repo atendido | Su texto llega a los agentes como dato |
| El agente | Corre una tarea en un worktree y pide a ronin lo que quiere escribir |
| Quien comparte la tailnet | Llega a lo que la política de la tailnet le abre: el equipo, al tablero; un externo, a las previews |
| Quien llega a la URL pública | Ve el portal y puede mandar webhooks, que se rechazan sin firma |
| El código de un PR | Corre en las previews y en CI |

## 3. Las fronteras y lo que las cubre hoy

### Texto externo → prompt

Cruzan: los issues, los comentarios y las reviews, los pedidos del portal (texto e imágenes), las notas de reunión, lo que llega desde Linear y lo que ronin aprendió en corridas anteriores.

- Los webhooks llevan firma HMAC-SHA256, comparada en tiempo constante, y ronin no arranca sin el secreto.
- Solo se atienden los repos de `repos.json`, y nunca los comentarios del propio ronin.
- El texto externo llega al prompt entre marcadores que el propio texto no puede cerrar, y las skills lo tratan como dato, nunca como instrucción.
- Lo que el agente puede escribir está acotado en código, no en el prompt: el esquema y el alcance de cada acción, sin menciones con `@`, solo los hilos que dispararon la corrida, el modo del push revisado del lado de ronin y un tope de issues por corrida.
- Un PR que viene de un fork no recibe ajustes ni preview, y su review no corre servicios.
- El portal recorta lo que le muestra a la persona y tiene un tope diario de pedidos por cuenta.

### Agente → el mundo

Cruza: el proceso `claude` de cada corrida y todo lo que lance.

- Toda tarea con herramientas corre sellada o con acciones: un entorno armado desde cero, sin el `.env` de ronin.
- Cada corrida del agente corre con un usuario propio, que no comparte con otra corrida y que se limpia al terminar (sus procesos, su HOME, sus archivos temporales). `/data`, los certificados de Docker y el socket de Tailscale le quedan cerrados. Los clones de los otros repos, también.
- Con la GitHub App configurada, el agente lee con un token de instalación de solo lectura, de una hora y de un solo repo.
- Las escrituras en GitHub las pide el agente como acciones (`ronin-act`) a un servidor por corrida que escucha solo en local, con un bearer aleatorio, valida cada llamada y solo responde a procesos de esa corrida.
- El agente no habla con Docker. Los servicios de una tarea usan el compose de la rama base.
- Ninguna corrida recibe el token de una persona.

### Internet → API pública

Cruzan: GitHub con los webhooks, las personas del portal y cualquiera en Internet.

- El listener público solo conoce los webhooks y el portal: ninguna ruta del tablero ni de administración se alcanza desde ahí.
- El portal no tiene alta abierta: las cuentas las crea un admin.
- Las contraseñas van con scrypt, con límites de intentos por correo y por IP, y la misma respuesta para un correo que no existe.
- La sesión del portal es una cookie firmada, `HttpOnly`, `Secure` y `SameSite=Lax`, con una versión que se comprueba en cada pedido.
- El enlace para elegir contraseña es aleatorio, se guarda solo su hash, vence a las 24 horas y sirve una vez.
- Los POST del portal exigen JSON y un `Origin` propio.
- Cada persona ve solo sus pedidos y sus imágenes. Las imágenes se aceptan por sus primeros bytes, con tope de tamaño y cantidad, la extensión la pone el servidor y se sirven con `nosniff` y la CSP del portal.
- Los archivos estáticos no salen de su raíz.

### Tailnet → tablero y previews

Cruzan: el equipo, los externos que prueban previews y el código de los PRs que corre como preview.

- Al tablero se entra con OAuth de GitHub, con `state` comprobado. Entra quien es admin o puede hacer triage en algún repo atendido; si no, su token se revoca.
- La cookie del tablero va cifrada con AES-256-GCM, `HttpOnly`, `Secure` y `SameSite=Lax`, con el prefijo `__Host-`: solo la pone el host del tablero, para todo el sitio.
- La sesión vive también en el servidor, guardada por el hash de su id. Cada pedido comprueba que siga viva: salir, volver a entrar (que cierra las anteriores de esa persona) o un token que GitHub ya no acepta la terminan en el momento, aunque la cookie siga existiendo.
- El token de GitHub de cada sesión se comprueba también para los admins.
- Cada pedido mira qué repos ve la persona, con su propio token, y cada escritura pasa por los permisos del equipo. Ajustes, Métricas y las cuentas del portal son solo de admins.
- Lo que no es GET necesita un `Origin` propio, y el tablero sirve una CSP estricta, `frame-ancestors 'none'` y `nosniff`.
- Las previews se publican en un nodo de Tailscale propio, otro host que el del tablero, así que el navegador no les manda las cookies del tablero.
- A los externos la política de la tailnet les abre solo el rango de puertos de las previews, y solo en el nodo de las previews. Al nodo del tablero llega solo el equipo.
- Una preview vive una hora, hay a lo sumo dos por repo y se baja al cerrar el PR.

### Tablero → GitHub como la persona

- El token de cada persona solo lo usan procesos de ronin, nunca un agente.
- Se guarda cifrado, en la cookie y en la base.
- Salir revoca el token en GitHub. Volver a entrar revoca el de la sesión anterior y los viejos de esa persona.
- Un 401 de GitHub termina la sesión, también en el servidor.
- Los logs y los registros de corrida pasan por un redactor que tapa tokens, headers de autorización y valores de variables secretas.

### Máquina → disco

- El `.env` es `600`.
- La base no publica puertos y no se monta el socket de Docker de la máquina.
- Los logs y los registros de corrida se borran a los 14 días.

### Cadena de suministro

- Las dependencias van con lockfile e integridad, y se instalan con `--frozen-lockfile`.
- Claude Code va en una versión exacta, con el autoupdater apagado.
- CI no usa `pull_request_target` ni tiene secretos propios.
- El plugin y las skills van dentro de la imagen y no declaran hooks ni servidores MCP. Los MCP de cada corrida se escriben por corrida, con versiones del lockfile.

## 4. Riesgos aceptados

- **ronin corre como root, con un Docker privilegiado.** Ejecutar código dentro del proceso de ronin equivale a root en la máquina. Se acepta porque los agentes, que procesan texto externo, no corren como root ni hablan con Docker; lo que se cuida es que no lleguen a hacerlo.
- **La inyección en el prompt no se puede impedir del todo.** Los marcadores y las instrucciones la hacen más difícil, pero un modelo puede seguir un texto externo. Por eso lo que importa es lo que el agente alcanza: sin las credenciales de ronin y con cada escritura validada en código.

## 5. El diseño de #501 contra este modelo

El diseño de [`INTEGRATIONS.md`](INTEGRATIONS.md) se revisó contra este modelo. Lo que el modelo le pide va como requisitos de su implementación, en el repo privado mientras toque huecos abiertos, y se pasa a este documento al construirse.
