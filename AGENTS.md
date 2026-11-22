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

La instalación en vivo de ronin está congelada mientras se trabaja en el roadmap (#506): sigue en la versión que tenía, aunque se mergeen pull requests. Ningún agente la actualiza ni la toca:

- No corras `scripts/deploy.sh`, ni `docker compose build`, `up`, `restart` o `down` sobre la instalación en vivo.
- No cambies su `.env`, su base ni sus volúmenes, ni corras migraciones contra ella.
- No dejes en otra rama el checkout desde el que corre el compose en vivo: queda en `main`. Para trabajar, usa un worktree aparte.

Lo nuevo se prueba en el entorno de prueba (#507), con su propia base, sus volúmenes y su repositorio de juguete, nunca contra los repositorios de producto.

Se despliega solo si quien mantiene el repositorio lo pide explícitamente en la conversación, y antes se respalda y se etiqueta la versión que corre, para poder volver atrás (ver [Volver a una versión](https://oskr814.github.io/ronin/operar/docker/#volver-a-una-versión)). Mergear un pull request no es pedir un despliegue.

## La rama del roadmap

Mientras dura el roadmap (#506) hay dos ramas largas:

- **`main`** es lo que corre en producción, más las correcciones críticas. Solo recibe esas correcciones.
- **`roadmap`** es donde se integra el trabajo del roadmap. Todo pull request del roadmap va contra `roadmap` (`gh pr create --base roadmap`), y cada rama de trabajo sale de ella.

**Una corrección crítica:**
1. Una rama desde `main` y un pull request contra `main`.
2. Se despliega solo si quien mantiene el repositorio lo pide (ver *No se despliega*).
3. Después se mergea `main` en `roadmap`, con un merge commit y sin rebase, para que la corrección no se pierda.

**Al lanzar,** `roadmap` se mergea en `main` con un merge commit.

El sitio de documentación se publica desde `main`, así que lo que cambia en `roadmap` se documenta en su pull request y se publica al lanzar.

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

El test `test/tone/tone.test.ts` busca el voseo, las abreviaturas y «pull request» escrito a mano en el tablero y el portal, y hace fallar el CI si encuentra algo. `pnpm tone <archivo o carpeta>` muestra qué encontró. Un texto que no lee una persona (un prompt, una respuesta a un agente), o una palabra citada como lo que no se escribe, lleva en la línea de antes un comentario con el motivo: `// tone: keep` en TypeScript, `# tone: keep` en un script de shell y `<!-- tone: keep -->` en una página. `test/tone/baseline.json` quedó vacío al terminar la pasada de #611 y no se vuelve a llenar.

## El formato lo pone Prettier

Antes de subir, corre `pnpm format`: formatea con Prettier los archivos que cambia la rama, y el CI rechaza un pull request que los deja sin formatear. Contra `main`, `BASE=origin/main pnpm format`. Los archivos que el pull request no toca no se formatean: eso va en un pull request propio (#505), para que la review vea solo el cambio.

Prettier no separa el código en pasos, y eso lo pones tú. Va una línea en blanco entre los bloques lógicos de una función: después de las declaraciones que preparan algo, antes y después de un `if` o un `for` de varias líneas, después de un `return` o `continue` temprano, y antes del `return` final. En los tests, separa Arrange, Act y Assert con una línea en blanco cada uno.

## La documentación va en el mismo pull request

Si un pull request cambia algo que se ve (un comando, una acción del tablero, la UI, el portal, la configuración, la instalación), actualiza en ese mismo pull request la página que lo cuenta en `docs/site/src/content/docs/`. Si cambia el diseño, actualiza `docs/DESIGN.md`. Si cambia cuándo se bloquea, actualiza `docs/BLOCKING.md`. No dejes la documentación para un pull request aparte: quien hace el cambio es quien mejor sabe qué cambió.

Si no cambia nada visible, dilo en la descripción: «Docs: no cambia nada visible».

Cómo escribir y probar el sitio: [Documentar un cambio](https://oskr814.github.io/ronin/contribuir/documentacion/). Las capturas y los ejemplos siguen la lista de arriba: datos inventados.
