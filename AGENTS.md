# Para los agentes que trabajan en este repositorio

## El repositorio es público

`Oskr814/ronin` es público: el código, los issues, los pull requests, los comentarios, los commits y el sitio de documentación los puede leer cualquiera. Los repositorios de producto que ronin atiende son privados, y lo que se ve de ellos no puede salir de ahí.

No pongas en nada que vaya a GitHub:

- **Correos de personas:** del equipo, de clientes o de quien use el portal. En ejemplos y en la documentación, usa marcadores como `persona@gmail.com`.
- **Direcciones internas:** IPs de la red local, nombres de máquinas o de la tailnet, puertos de servicios internos. Usa marcadores como `https://<host>.<tailnet>.ts.net:8443`.
- **Secretos:** API keys, tokens, contraseñas, el contenido de `.env`. Ni siquiera recortados.
- **Las empresas y sus dominios:** el nombre de las organizaciones de los repositorios de producto, de las empresas para las que se trabaja (aunque un repositorio se llame igual) y sus dominios, también el del portal. En ejemplos, usa `northwind/shoppingcart`, `contoso/contoso` y `pedidos.example.com`.
- **Datos de los productos y sus clientes:** nombres de clientes o de personas, pedidos, montos, el texto de un pedido del portal o de las notas de una reunión, capturas con datos reales. Si un issue o un pull request lo necesita como ejemplo, inventa uno.
- **Código de los repositorios de producto:** citas de archivos o diffs de un repositorio privado.

Los nombres de los repositorios de producto que no nombran a una empresa (sin su organización) y las cuentas de GitHub de ronin ya están en la documentación y pueden seguir apareciendo.

Si algo de eso hace falta para trabajar, va en el directorio de datos de ronin, en `.env` o en los repositorios privados, nunca en este. Antes de publicar un issue, un comentario o un pull request, revisa el texto con esta lista.

## No se despliega

Ningún agente actualiza ni toca la instalación en vivo de ronin, aunque se mergeen pull requests:

- No corras `scripts/deploy.sh`, ni `docker compose build`, `up`, `restart` o `down` sobre la instalación en vivo.
- No cambies su `.env`, su base ni sus volúmenes, ni corras migraciones contra ella.
- No dejes en otra rama el checkout desde el que corre el compose en vivo: queda en `main`. Para trabajar, usa un worktree aparte.

Lo nuevo se prueba en el entorno de prueba (#507), con su propia base, sus volúmenes y su repositorio de juguete, nunca contra los repositorios de producto.

Se despliega solo si quien mantiene el repositorio lo pide explícitamente en la conversación, y antes se respalda y se etiqueta la imagen que corre, para poder volver atrás (ver [Volver a una versión](https://oskr814.github.io/ronin/operar/docker/#volver-a-una-versión)). Mergear un pull request no es pedir un despliegue. En Git, los tags son solo las versiones publicadas (`v2026.12.24-1`): un despliegue no crea ninguno.

## Una sola rama

Todo pull request va contra `main`, y cada rama de trabajo sale de ella. La rama `roadmap` (#506) se mergeó en `main` al lanzar y ya no se usa.

## El código en inglés

El código va en inglés: los nombres de archivos y carpetas, las rutas de la API, las funciones, las variables, los tipos y las clases. Los comentarios pueden ir en español, y en español siguen también lo que lee la gente (la UI, los correos, lo que ronin escribe en GitHub), la documentación y los prompts.

Lo que ya está guardado se queda como está: las tablas y columnas, los nombres de las migraciones aplicadas, y los valores y claves de los datos (los permisos del equipo, los archivos de datos, las claves del JSON que devuelven los agentes). Una tabla o migración nueva va en inglés.

## El tono

Todo lo que lee una persona sigue la misma regla: la UI del tablero y del portal, los correos, los mensajes de error de la API, los logs, lo que ronin escribe en GitHub, lo que imprimen los scripts de `scripts/`, este archivo y el sitio de documentación. Los prompts de los agentes quedan fuera, porque le hablan a Claude, pero lo que los agentes escriben en GitHub sí la sigue.

- **Primero, lo impersonal:** «Falta el texto», «No se pudo guardar. Se puede volver a intentar».
- **Botones, menús y títulos,** en infinitivo o con un sustantivo: «Guardar», «Volver a intentar», «Nuevo workspace».
<!-- tone: keep, «acá» is quoted as what not to write. -->
- **Cuando hace falta dirigirse a la persona, «tú»,** sin voseo ni regionalismos: «Selecciona», «Vuelve a intentarlo», «Inicia sesión», «aquí» (no «acá»).
- **Las palabras completas:** «repositorio», «aplicación», «administrador», «configuración», «documentación», «información». «Issue» se queda. Los nombres propios de un producto, un archivo o un comando quedan como son (`ronin.app.json`, `/preview`).
- **Lo que nombra una cosa de una integración lo dice la integración:** «pull request» en GitHub, «merge request» en GitLab. En el tablero y el portal no se escribe a mano: sale del vocabulario de la integración. Donde no hay contexto, «cambio».
- **Cada pull request en que se divide un spec es una «parte»:** «Parte 2 de 3», «Parte 2». `slice` es su nombre en el código, la base, las ramas y los prompts (#1208).
- **El tablero no nombra a ronin** (#1347, #1357): lo dice en tercera persona o en impersonal, también cuando se trata del producto. «Actualización disponible», no «Hay una versión nueva de ronin»; «Se mergea cuando pasen los checks», no «ronin lo mergea»; «Esta instalación sigue en v2026.12.8-1». Si hace falta un sujeto, es la cosa: la instalación, el tablero, la corrida, el agente. Quedan el nombre como autor de un mensaje o de un commit, para distinguirlo de los demás, y lo que se llama así (`ronin.app.json`, un comando). `test/tone/names.test.ts` lo prueba: los textos de antes están contados por archivo en `test/tone/names-baseline.json`, no pueden aumentar y salen de la lista al corregirse. El portal sigue nombrándolo.
- **Lo que ronin escribe en un repositorio o en un tracker no lo nombra** ni manda al tablero (#1347): dice qué pasó o de dónde salió. Lo que necesita para reconocer lo suyo va en una marca oculta, `<!-- ronin:… -->`. `test/tone/names.test.ts` lo prueba en los archivos que arman esos textos: uno nuevo se agrega a su lista.

El test `test/tone/tone.test.ts` busca el voseo, las abreviaturas, `slice` y «pull request» escrito a mano en el tablero y el portal, y hace fallar el CI si encuentra algo. `pnpm tone <archivo o carpeta>` muestra qué encontró. Un texto que no lee una persona (un prompt, una respuesta a un agente), o una palabra citada como lo que no se escribe, lleva en la línea de antes un comentario con el motivo: `// tone: keep` en TypeScript, `# tone: keep` en un script de shell y `<!-- tone: keep -->` en una página. `test/tone/baseline.json` quedó vacío al terminar la pasada de #611 y no se vuelve a llenar.

## El formato lo pone Prettier

Antes de subir, corre `pnpm format`: formatea con Prettier todo el repositorio, menos lo que deja fuera `.prettierignore` (el Markdown y el código de terceros), y el CI rechaza un pull request con algo sin formatear. También tiene que pasar `pnpm lint` (ESLint; ver [Ordenar el código](https://oskr814.github.io/ronin/contribuir/codigo/#el-lint)).

Prettier no separa el código en pasos, y eso lo pones tú. Va una línea en blanco entre los bloques lógicos de una función: después de las declaraciones que preparan algo, antes y después de un `if` o un `for` de varias líneas, después de un `return` o `continue` temprano, y antes del `return` final. En los tests, separa Arrange, Act y Assert con una línea en blanco cada uno.

## Un archivo, una cosa

Un `.tsx` llega hasta 400 líneas y un `.ts` hasta 500: lo que crece se parte en una carpeta con su mismo nombre. Las partes de una página del tablero o del portal van junto a ella, en `pages/<dominio>/components/<Página>/`, una por archivo, y la página solo compone. `test/style/size.test.ts` lo prueba; los archivos que ya se pasaban están en `test/style/size-baseline.json`, no pueden crecer y salen de la lista al partirse. Ver [Ordenar el código](https://oskr814.github.io/ronin/contribuir/codigo/).

## Un solo formato en la UI

Lo que ya tiene un formato en el tablero o el portal se reusa; no se inventa otro para algo parecido:

- **Una conversación con ronin** (el spec, un pedido, una reunión, la que venga) usa el componente de `src/ui/components/conversation/`, con el estilo de un agente web: una columna central, las respuestas de ronin como texto con sus pasos colapsados, los mensajes de una persona en un globo a la derecha, lo que ronin propone en una tarjeta (`Card`) y la caja (`Composer`) fija al pie, con su botón redondo para enviar o **Detener**. La pantalla solo aporta lo suyo: las tarjetas y el panel de contexto.
- **Los comentarios sobre el código** (en Archivos y en la review, entre personas, como en GitHub) son un hilo como los de review (`.dthread`): cada mensaje con su autor, y **Responder** al pie. Su caja es la de un comentario (`.dcomp`): el texto, y sus botones abajo a la derecha, con el principal primero.
- **Un botón** es `btn-s`, y el principal lleva `primary`. Ver [Los botones de acción](#los-botones-de-acción).

Antes de dibujar algo nuevo, busca dónde el tablero ya muestra algo parecido y usa ese componente. Si ninguno sirve, se propone uno en un prototipo antes de programarlo.

Lo mínimo: un texto no repite lo que ya dicen el título o la acción (un placeholder dice lo que falta, no lo que hace el botón), y lo que se le pide a ronin se pide donde está su contexto (las líneas de un archivo, el chat de la preview), no en una caja suelta.

## Los botones de acción

Todo botón del tablero que hace algo sigue esta regla:

- **Una sola altura:** la de `btn-s`, 32 px y 40 en el teléfono (`--btn-h`). Una pantalla no la cambia.
- **Tres niveles:** la acción primaria, con relleno (`btn-s primary`); las demás, neutras con borde (`btn-s`); y el rojo con relleno (`btn-s danger-solid`), solo para confirmar algo destructivo. El verde es de los estados, no de los botones.
- **A lo mucho dos botones** por página o por sección, y una sola primaria a la vez. Con una o dos acciones se muestran directo; con más, quedan la primaria y el menú **Acciones ▾** (`MoreActions`, o `HeadButtons` en la cabecera de una ficha).
- **La primaria va primero, a la izquierda;** después, la secundaria o **Acciones**. En un diálogo, lo que confirma va antes de **Cancelar** o **Volver**, y los botones empiezan a la izquierda.
- **La primaria es el paso que sigue** y cambia con el estado (`pages/item/components/Head/next.ts`). Si no toca hacer nada, porque hay una corrida en curso o el trabajo terminó, no hay primaria.
- **Lo destructivo nunca es la primaria:** va al final del menú, separado y en rojo.
- **Solo texto:** sin «…» al final, «⋯», «+», «✓» ni «↗». Se exceptúan la flecha de **Acciones ▾**, la tecla de un atajo, que no se muestra en el teléfono, y lo que está en curso («Creando…»).
- **En el teléfono,** los dos botones comparten una fila y el menú se abre a todo el ancho.

Los iconos de una barra de herramientas (← →, comentar un archivo) y los enlaces no son botones de acción. `test/style/buttons.test.ts` prueba lo que se puede leer en el código: la clase, la altura y los textos.

## También en el teléfono

El tablero y el portal se usan también desde un teléfono, y ahí tienen que verse ordenados y poder usarse, no solo caber. Todo cambio de UI, y todo prototipo, se mira también a 360–412 px de ancho:

- **Sin scroll horizontal** de la página. Lo que no cabe se corta con «…», pasa a la línea siguiente entero o va a un menú; nunca se parte en columnas angostas.
- **Lo principal, arriba:** el título y lo que se decide se ven sin bajar media pantalla. Los botones de la cabecera no se apilan uno por fila.
- **Que se pueda tocar:** áreas de al menos 36 px. Lo que solo funciona con el teclado (los atajos) o al pasar el mouse tiene otra forma de hacerse.
- **Nada tapa el contenido sin poder cerrarse:** paneles, menús, barras fijas y el botón del chat.

En «Cómo se verificó», el pull request dice cómo se vio en el teléfono, o que no se miró.

## La documentación va en el mismo pull request

Si un pull request cambia algo que se ve (un comando, una acción del tablero, la UI, el portal, la configuración, la instalación), actualiza en ese mismo pull request la página que lo cuenta en `docs/site/src/content/docs/`. Si cambia el diseño, actualiza `docs/DESIGN.md`. Si cambia cuándo se bloquea, actualiza `docs/BLOCKING.md`. No dejes la documentación para un pull request aparte: quien hace el cambio es quien mejor sabe qué cambió.

Si no cambia nada visible, dilo en la descripción: «Docs: no cambia nada visible».

Cómo escribir y probar el sitio: [Documentar un cambio](https://oskr814.github.io/ronin/contribuir/documentacion/). Las capturas y los ejemplos siguen la lista de arriba: datos inventados.
