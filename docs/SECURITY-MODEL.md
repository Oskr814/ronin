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
- En modo personal ([#503](https://github.com/Oskr814/ronin/issues/503)), la credencial de GitHub que eligió el dev (un token o una App) y su cuenta de Claude, con las que ronin trabaja.

## 2. Quién está del otro lado

| Actor                                                      | Qué puede hacer, por diseño                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Una persona del equipo                                     | Entra al tablero por la tailnet con su cuenta de GitHub y hace lo que su permiso en el repo y en el equipo le dejan |
| Quien pide por el portal                                   | Tiene una cuenta que crea un admin. Ve y sigue solo sus pedidos; con el rol Pedidos, lee también los de otras personas en sus aplicaciones                                                     |
| Quien escribe en un issue o un PR de un repo atendido      | Su texto llega a los agentes como dato                                                                              |
| El agente                                                  | Corre una tarea en un worktree y pide a ronin lo que quiere escribir                                                |
| Quien comparte la tailnet                                  | Llega a lo que la política de la tailnet le abre: el equipo, al tablero; un externo, a las previews                 |
| Quien llega a la URL pública                               | Ve el portal y puede mandar webhooks, que se rechazan sin firma                                                     |
| El código de un PR                                         | Corre en las previews y en CI                                                                                       |
| El dev, en modo personal                                   | Corre ronin en su máquina, como él: entra al tablero con un enlace que imprime ronin y le delega issues             |
| Lo demás que corre en la máquina del dev, en modo personal | Llega a lo que la máquina publica en su `127.0.0.1`                                                                 |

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
- Las contraseñas van con scrypt, con límites de intentos por correo y por IP, y la misma respuesta para un correo que no existe. El intento se cuenta antes de comprobarlo, se comprueban pocas contraseñas a la vez y, con la cola llena, se responde 429. Vale también para el login del tablero.
- La cantidad de correos e IPs que recuerdan esos límites tiene un tope.
- La IP de quien entra sale de `X-Forwarded-For` solo si quien se conecta es un proxy de confianza (`RONIN_TRUSTED_PROXIES`), y se toma la que anotó el proxy, no la que mandó el cliente.
- El cuerpo de un webhook tiene un tope de tamaño (25 MB, el de GitHub) y de tiempo, y los que se leen a la vez, un tope en conjunto. Sin una firma con la forma esperada, no se lee.
- La sesión del portal es una cookie firmada, `HttpOnly`, `Secure` y `SameSite=Lax`, con una versión que se comprueba en cada pedido.
- El enlace para elegir contraseña es aleatorio, se guarda solo su hash, vence a las 24 horas y sirve una vez.
- Los POST del portal exigen JSON y un `Origin` propio.
- Cada persona ve solo sus pedidos y sus imágenes. Las imágenes se aceptan por sus primeros bytes, con tope de tamaño y cantidad, la extensión la pone el servidor y se sirven con `nosniff` y la CSP del portal.
- Los archivos estáticos no salen de su raíz.

### Tailnet → tablero y previews

Cruzan: el equipo, quien pide con el rol Pedidos, los externos que prueban previews y el código de los PRs que corre como preview.

- Al tablero se entra con una cuenta de ronin (#617): correo y contraseña (scrypt), las mismas cuentas del portal. Nadie se registra: un admin da la cuenta y la persona crea su contraseña con un enlace de un solo uso por correo. Los intentos fallidos tienen tope por correo y por IP, y un correo sin cuenta responde igual que una contraseña mal.
- La cookie del tablero va cifrada con AES-256-GCM, `HttpOnly`, `Secure` y `SameSite=Lax`, con el prefijo `__Host-`: solo la pone el host del tablero, para todo el sitio.
- La sesión vive también en el servidor, guardada por el hash de su id. Cada pedido comprueba que siga viva y que la cuenta siga activa y con la misma contraseña: salir, cambiar la contraseña, desactivar la cuenta o sacar a la persona de la lista la terminan en el momento, aunque la cookie siga existiendo. La cookie no lleva ningún token.
- Lo que el tablero hace en GitHub como la persona va con la cuenta de GitHub que ella conectó en «Mis cuentas», sellada en la base con `RONIN_CONNECTIONS_KEY`. Sin conectarla, no se hace.
- Cada pedido mira qué repos ve la persona: con su cuenta de GitHub conectada, los que GitHub le da; sin ella, los que le dio un admin. Cada escritura pasa por los permisos del equipo. Ajustes, Métricas y las cuentas del portal son solo de admins.
- Quien tiene el rol Pedidos (#1467, experimental y apagado por defecto) entra al tablero sin ser del equipo: su sesión no lleva un usuario, y la atiende una API aparte, que solo tiene sus pedidos, Novedades y sus preferencias de correo. Las rutas del tablero no existen para esa sesión, y un test las recorre todas. Quitarle el rol, desactivar la cuenta o apagar el ajuste termina la sesión. El prototipo de sus pedidos es HTML que escribió un agente, servido en el origen del tablero: su CSP no deja correr ningún script de la página ni alcanzar nada de afuera, y solo lo abre quien lo pidió y el equipo que ve el repositorio. Lo escribe un agente sin terminal, en un checkout de un usuario propio.
- El cuerpo de un pedido a la API tiene un tope de tamaño que se aplica mientras llega, además del de cada ruta.
- Lo que no es GET necesita un `Origin` propio, y el tablero sirve una CSP estricta, `frame-ancestors 'none'` y `nosniff`.
- Las previews se publican en un nodo de Tailscale propio, otro host que el del tablero, así que el navegador no les manda las cookies del tablero.
- A los externos la política de la tailnet les abre solo el rango de puertos de las previews, y solo en el nodo de las previews. Al nodo del tablero llega solo el equipo y, si se enciende el rol Pedidos, quien pide con él: para esas personas, lo que las separa del resto del tablero es su rol, no la red.
- Una preview vive una hora, hay a lo sumo dos por repo y se baja al cerrar el PR.
- Las variables que una persona le da a una preview (#1162) van selladas en la base con `RONIN_CONNECTIONS_KEY`, fuera de los respaldos, y se borran al bajarla. No pasan por el agente, ni por mensajes, comentarios o logs, y la API no las devuelve. Las lee el código del PR, que puede mostrarlas o mandarlas: no son para secretos que se usen en otro lado.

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
- La imagen y el instalador de cada versión salen firmados de `publish.yml`. Los scripts comprueban la firma de la imagen al descargarla, si hay un `gh` que pueda; si no, lo dicen. Una guía falsa con otro script queda fuera de lo que se puede impedir: `SECURITY.md` dice cómo reconocerla.
- CI no usa `pull_request_target` ni tiene secretos propios.
- El plugin y las skills van dentro de la imagen y no declaran hooks ni servidores MCP. Los MCP de cada corrida se escriben por corrida, con versiones del lockfile.

### Modo personal

El modo personal ([#503](https://github.com/Oskr814/ronin/issues/503), [guía](https://oskr814.github.io/ronin/operar/modo-personal/)) cambia las fronteras: no hay tailnet ni listener público. Hay una persona, su máquina y la credencial de GitHub que eligió: un token suyo, el de una cuenta de ronin, o una GitHub App. Lo que este documento dice de la tailnet y del listener público es de una instalación de un equipo.

Cruzan: el dev desde su navegador, los agentes que trabajan lo que delega, y lo que GitHub cuenta de sus repos.

- **El tablero escucha solo en la máquina.** Se publica en su `127.0.0.1`, nunca en la red local, y responde solo a un `Host` de `ronin.localhost`, `localhost` o `127.0.0.1` con su puerto. Desde otra máquina se llega por un túnel SSH, cifrado.
- **Se entra con un enlace de un solo uso.** Es aleatorio, vence a los 10 minutos, se guarda solo su hash y uno nuevo reemplaza al anterior. Abre la misma sesión que el tablero de un equipo: guardada en el servidor y con su cookie `__Host-`. Lo que no es GET no se acepta con un `Origin` de otro sitio.
- **No hay listener público ni webhooks.** ronin le pregunta a GitHub si algo cambió, con esa credencial. Una App creada aquí tampoco tiene webhooks. Nada de Internet llega a la máquina por ronin.
- **La credencial de GitHub queda en la máquina:** se elige en el tablero, y ronin la guarda cifrada en su base con `RONIN_CONNECTIONS_KEY`, que está en `.env.personal` (solo lo lee el dev, `600`). El token de `gh` del dev no se usa ni entra al contenedor: `local.sh` solo le pregunta a `gh` quién es. La base solo se alcanza desde adentro de su compose.
- **Las corridas, aisladas como en un servidor.** Cada una corre con un usuario propio dentro del contenedor, con un Docker propio (Docker-in-Docker). El socket de Docker de la máquina nunca se monta, y el agente no ve los archivos del dev ni el directorio de su cuenta de Claude.
- **Lo de ronin se distingue de lo del dev,** aunque salga de la misma cuenta: ronin anota en su base lo que escribió, y cada commit de un agente lleva la línea `Ronin-Run: <id>`, sin la cual el push se rechaza.
- **ronin trabaja solo lo que el dev delega desde el tablero.** No lee órdenes en comentarios: con la cuenta del dev, quien lo mencione le estaría dando una orden a ronin. No hace reviews de PRs de otros, exploraciones, despliegues ni el portal.
- **La app de una preview queda en un puerto del `127.0.0.1`** ([#596](https://github.com/Oskr814/ronin/issues/596)), http y sin entrada: ronin la publica con un proxy propio, en el rango `RONIN_PREVIEW_PORTS`, nunca en la red local. Corre el código de un pull request, como en un servidor: dentro del contenedor, con el usuario aislado de la corrida y el Docker propio. Lo que corre en la máquina del dev llega a ella, como a cualquier servidor de desarrollo suyo. Su URL va en `preview.localhost`, otro host que el del tablero: la cookie de la sesión no tiene `Domain`, así que el navegador no se la manda a la app, por cualquiera de sus hosts que el dev haya entrado. Al reiniciar ronin se bajan las que había.
- **Parar no corta lo que corre.** El servidor espera a las corridas en curso, hasta 30 minutos.

Lo que el modo personal todavía no cubre se sigue, como el resto, en el repo privado.

## 4. Riesgos aceptados

- **ronin corre como root, con un Docker privilegiado.** Ejecutar código dentro del proceso de ronin equivale a root en la máquina. Se acepta porque los agentes, que procesan texto externo, no corren como root ni hablan con Docker; lo que se cuida es que no lleguen a hacerlo.
- **En modo personal, con un token del dev, ronin actúa con su cuenta.** Lo que hace en GitHub lo hace él, con los permisos de ese token: uno clásico, el que hace falta para leer los checks, alcanza todos los repos de la cuenta. Con una App, ronin actúa como su bot, solo en los repos donde se instaló. En GitHub no se ve a simple vista qué escribió ronin y qué el dev: lo dicen la base de ronin y, en los commits, el trailer. ronin trabaja solo lo que el dev le delega.
- **La inyección en el prompt no se puede impedir del todo.** Los marcadores y las instrucciones la hacen más difícil, pero un modelo puede seguir un texto externo. Por eso lo que importa es lo que el agente alcanza: sin las credenciales de ronin y con cada escritura validada en código.

## 5. El diseño de #501 contra este modelo

El diseño de [`INTEGRATIONS.md`](INTEGRATIONS.md) se revisó contra este modelo. Lo que el modelo le pide va como requisitos de su implementación, en el repo privado mientras toque huecos abiertos, y se pasa a este documento al construirse.
