# Rendimiento

Los números objetivo de ronin y cómo está hoy ([#504](https://github.com/Oskr814/ronin/issues/504)). Que el tablero se sienta como una app de primer nivel: rápido al abrir, al cambiar de ítem y al actuar, sin esperas visibles ni saltos.

## Cómo se mide

- **El servidor y el tick:** `pnpm timings [días]` resume lo que guarda la instalación: cada ruta de la API con sus percentiles y su tiempo en GitHub, cada clic del tablero hasta ver su resultado (`CLIC …`, #368) y cada tick con sus pasos y sus llamadas a GitHub (#370). Ver [Medir el servidor](https://oskr814.github.io/ronin/operar/servidor/). Los percentiles son por tramo: «≤ 250 ms» quiere decir que cayó en el tramo de 100 a 250 ms.
- **El tablero en el navegador:** `pnpm perf` abre el tablero de una instalación en Chromium, con un navegador nuevo y sin caché en cada corrida, y mide desde el clic hasta ver el resultado. También recorre Archivos hasta el final, de a una pantalla. Suma el servidor, GitHub y el trabajo de la página. También cuenta las tareas del navegador de más de 50 ms, que son las que traban la página. `--cpu 4` corre la página con la CPU cuatro veces más lenta, más cerca de una notebook común que de una máquina de desarrollo.
- **El peso del tablero:** `pnpm perf --bundle`, después de `pnpm build`.

- **Sobre datos fijos:** `pnpm perf --fixed` sirve el build del tablero, como lo sirve el servidor, contra una API inventada en `scripts/perf-fixed.ts`: un repo, 40 issues en la barra y un PR de 300 archivos de 58 líneas. No hace falta ronin corriendo ni GitHub, así que sirve en cualquier lado, el CI también. `--build <carpeta>` mide otro build, para comparar.
- **Contra los objetivos:** `--budget` compara las medianas con los objetivos de abajo y falla si alguno no se cumple. Con `--bundle`, el JS al abrir contra los 250 KB gzip. `--screens N` recorre solo N pantallas de Archivos.

```bash
pnpm perf --url http://ronin.localhost:3940 --login '<enlace>' --issue owner/repo#N --pr owner/repo#N --runs 5 --cpu 4
pnpm perf --bundle --budget
pnpm perf --fixed --runs 3 --screens 60 --budget
```

`--login` es un enlace para entrar (en modo personal, `pnpm ronin:open`). `--issue` es un trabajo de ronin, que se abre desde la barra lateral. `--pr` se abre por su enlace y después en Archivos: conviene uno grande. Solo lee, no escribe nada.

## Los objetivos

En el navegador, con `--cpu 4`. En el servidor, sobre el uso real.

| Qué                                                    | Objetivo                           | Hoy                                                                        |                              |
| ------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------- | ---------------------------- |
| Abrir el tablero, sin caché del navegador              | ≤ 1 s                              | 524 ms                                                                     | ✅                           |
| Abrir el tablero, con caché                            | ≤ 300 ms                           | 215 ms                                                                     | ✅                           |
| Abrir un ítem desde la barra, o un PR por su enlace    | ≤ 500 ms                           | 289 ms y 356 ms                                                            | ✅                           |
| Archivos de un PR común (2 archivos)                   | ≤ 500 ms                           | 171 ms                                                                     | ✅                           |
| Archivos de un PR grande (300 archivos, 17.400 líneas) | ≤ 1 s, sin tareas de más de 200 ms | 536 ms, la mayor tarea de 168 ms (era 5,7 s, con una de 4,1 s)             | ✅                           |
| Recorrer Archivos de un PR grande hasta el final       | sin tareas de más de 200 ms        | la mayor, 95 ms                                                            | ✅                           |
| Una acción: lo que se pidió se ve en la página         | ≤ 100 ms                           | comentar, decidir y lo de Archivos se ven en el momento, desde #368 y #396 | ✅                           |
| Una acción: confirmada (`CLIC`), p90                   | ≤ 2,5 s                            | pedir ≤ 1 s, comentar ≤ 2,5 s, acción ≤ 5 s, decisión ≤ 5 s                | ❌ en acción y decisión      |
| Las lecturas del tablero (`GET`), p90                  | ≤ 250 ms                           | ver abajo                                                                  | ❌ en Archivos y despliegues |
| Las lecturas del tablero (`GET`), p99                  | ≤ 1 s                              | ver abajo                                                                  | ❌ en varias                 |
| Un tick por repo sin agentes, p50 de los últimos 6     | ≤ 15 s y ≤ 20 llamadas a GitHub    | 7,0 s y 13; 10,7 s y 18                                                    | ✅, con aviso                |
| El JS del tablero al abrir, comprimido                 | ≤ 250 KB gzip                      | 159 KB (era 232 KB)                                                        | ✅                           |

## La línea base de hoy

Del 15 de noviembre de 2026.

### En el navegador

`pnpm perf` contra ronin en modo personal, local, con el repo de juguete del entorno de prueba. Son 5 corridas y se toman las medianas. El PR grande tiene 300 archivos nuevos de 58 líneas cada uno. La red es local, así que el servidor y GitHub pesan menos que en una instalación de verdad. Para eso está la sección siguiente.

|                              | CPU 1×  |                | CPU 4×  |                |
| ---------------------------- | ------- | -------------- | ------- | -------------- |
|                              | mediana | la mayor tarea | mediana | la mayor tarea |
| Abrir el tablero             | 193 ms  | —              | 524 ms  | 145 ms         |
| Con caché                    | 109 ms  | —              | 215 ms  | —              |
| Abrir un issue de la barra   | 134 ms  | —              | 289 ms  | 80 ms          |
| Abrir un PR por su enlace    | 155 ms  | —              | 356 ms  | —              |
| Archivos, PR de 2 archivos   | 92 ms   | —              | 171 ms  | —              |
| Archivos, PR de 300 archivos | 1,46 s  | 999 ms         | 5,70 s  | 4,13 s         |

El primer contenido aparece a los 200 ms (500 ms con CPU 4×).

**Lo que más faltaba:** Archivos dibujaba todos los archivos y todas sus líneas de una vez. En el PR grande eran 17.400 filas, y la página quedaba trabada en una sola tarea de 1 s (4 s con CPU 4×). Ver [Archivos, después](#archivos-después).

**El peso:** el tablero es un solo archivo de JS, de 782 KB (232 KB gzip), más 153 KB de CSS (29 KB gzip). Una ficha o Archivos no se cargan aparte. Por la tailnet iba sin comprimir: ver [El envío, después](#el-envío-después).

### Archivos, después

Cada archivo se dibuja cuando se acerca a la vista, unas pantallas antes, y queda dibujado. Mientras tanto ocupa lo que ocuparían sus líneas. Un archivo al que se salta (`j`/`k`, el árbol, un comentario), el de la parada de la presentación y el que se está comentando se dibujan enseguida. El navegador no calcula el layout de los que no se ven (`content-visibility`): ocupan un alto estimado, y al tomar el real mueven el archivo al que se saltó, más todavía si cambió el ancho (el árbol o la barra lateral se ocultaron, #1077). Por eso el salto se corrige cuadro a cuadro hasta que nada se mueve, o hasta que la persona hace scroll (`files/scrollToStay.ts`). Seguir el archivo a la vista en el árbol ya no dibuja de nuevo la pestaña, y un archivo se vuelve a dibujar solo cuando cambia algo suyo.

| PR de 300 archivos               | CPU 1×  |                | CPU 4×  |                |
| -------------------------------- | ------- | -------------- | ------- | -------------- |
|                                  | mediana | la mayor tarea | mediana | la mayor tarea |
| Archivos, antes                  | 1,46 s  | 999 ms         | 5,70 s  | 4,13 s         |
| Archivos, ahora                  | 202 ms  | —              | 536 ms  | 168 ms         |
| Recorrerlo hasta el final, ahora | —       | —              | —       | 95 ms          |

Recorrerlo es de a una pantalla, unas 440, con una pausa de 50 ms entre cada una. Antes no se medía. Con la CPU 4×, dibujar cada archivo que llega lleva de 60 a 90 ms. Ctrl+F encuentra un archivo recién cuando se dibujó; para buscar uno por su nombre está el filtro del árbol.

### En el servidor

`pnpm timings 14` sobre la instalación del equipo, del 2 al 15 de noviembre de 2026. Casi todo ese tiempo corrió una sola versión. Las rutas van sin el nombre de los repos.

| Ruta                                    | n      | p50      | p90      | p99      | máx    | GitHub por request |
| --------------------------------------- | ------ | -------- | -------- | -------- | ------ | ------------------ |
| `GET /api/snapshot`                     | 47.356 | ≤ 100 ms | ≤ 100 ms | ≤ 250 ms | 2,7 s  | 0                  |
| `GET /api/items/:id/detail`             | 2.626  | ≤ 100 ms | ≤ 250 ms | ≤ 1 s    | 5,1 s  | 46 ms              |
| `GET /api/items/:id`                    | 758    | ≤ 50 ms  | ≤ 100 ms | ≤ 500 ms | 265 ms | 2 ms               |
| `GET /api/items/:id/files`              | 278    | ≤ 50 ms  | ≤ 1 s    | ≤ 2,5 s  | 1,6 s  | 90 ms              |
| `GET /api/items/:id/files/mine`         | 278    | ≤ 100 ms | ≤ 2,5 s  | ≤ 2,5 s  | 2,0 s  | 276 ms             |
| `GET /api/items/:id/files/presentation` | 40     | ≤ 1 s    | ≤ 2,5 s  | ≤ 2,5 s  | 1,6 s  | 441 ms             |
| `GET /api/explorations`                 | 4.552  | ≤ 25 ms  | ≤ 100 ms | ≤ 2,5 s  | 5,1 s  | 11 ms              |
| `GET /api/deploys`                      | 1.780  | ≤ 500 ms | ≤ 500 ms | ≤ 5 s    | 32,6 s | 426 ms             |
| `GET /api/requests`                     | 6.070  | ≤ 50 ms  | ≤ 100 ms | ≤ 500 ms | 357 ms | 7 ms               |
| `GET /api/requests/:n`                  | 12.244 | ≤ 25 ms  | ≤ 100 ms | ≤ 500 ms | 3,2 s  | 24 ms              |
| `GET /api/today`                        | 68     | ≤ 25 ms  | ≤ 50 ms  | ≤ 500 ms | 264 ms | 8 ms               |
| `POST /api/items/:id/actions`           | 84     | ≤ 100 ms | ≤ 2,5 s  | ≤ 5 s    | 3,5 s  | 307 ms             |
| `POST /api/items/:id/decision`          | 50     | ≤ 2,5 s  | ≤ 5 s    | ≤ 5 s    | 3,8 s  | 1,8 s              |
| `POST /api/items/:id/comment`           | 10     | ≤ 1 s    | ≤ 2,5 s  | ≤ 2,5 s  | 1,1 s  | 1,1 s              |
| `POST /api/items/:id/files/actions`     | 34     | ≤ 1 s    | ≤ 1 s    | ≤ 1 s    | 736 ms | 654 ms             |

**Los clics**, del clic a ver el resultado en la página:

| Clic                                         | n   | p50      | p90     |
| -------------------------------------------- | --- | -------- | ------- |
| `pedir` (una acción directa a ronin)         | 68  | ≤ 500 ms | ≤ 1 s   |
| `comentar`                                   | 10  | ≤ 2,5 s  | ≤ 2,5 s |
| `accion` (una acción que escribe en GitHub)  | 16  | ≤ 2,5 s  | ≤ 5 s   |
| `decision` (aprobar, mergear, pedir cambios) | 42  | ≤ 5 s    | ≤ 5 s   |

Lo que se ve enseguida ya está: el comentario aparece como _enviando…_ y la decisión como _Aprobando el PR…_ en el momento del clic (#368). El clic cuenta hasta la confirmación, y eso espera a GitHub. Una decisión manda la review (`submitReview`, 743 ms), y antes leía la revisión pendiente (`pendingReview`, 675 ms). Después, el navegador vuelve a leer Archivos. Comentar es `commentOnIssue`, casi 900 ms. Los despliegues leen los releases y las corridas de sus tags en cada vista.

### Las decisiones, después

Una decisión, sumar un comentario a la revisión y _Terminar revisión_ ya no le piden a GitHub la revisión pendiente antes de escribir: usan la que leyó Archivos, que el tablero guarda por persona. Si quedó vieja (la persona la mandó o la empezó en github.com), GitHub la rechaza, se vuelve a leer y se intenta una vez más, mientras no se haya escrito nada. Aprobar o cerrar sin comentarios pendientes tampoco hace esperar la relectura de lo de la persona, porque no lo cambió. Es una llamada a GitHub menos por clic, unos 700 ms. Se va a ver en el `CLIC decision` cuando se despliegue.

Después, lo que quedaba en la confirmación sin ser lo que se pidió:

- **Aprobar con auto-merge:** después de la review, el clic esperaba también al auto-merge, que lee todos los PRs abiertos y pone el label (1 a 3 s). Ahora el pedido de auto-merge vuelve en curso y termina en segundo plano. La página lo ve terminar por el bus, en su fila de Corridas. Lo mismo pasa con _Activar auto-merge_ desde Acciones.
- **Delegar un issue:** ponía los dos labels uno tras otro y después importaba el repositorio entero de GitHub al modelo, aunque el issue ya estuviera. En la instalación de prueba fueron 4,9 s con 5 llamadas. Ahora los labels van en una sola llamada a la API REST, que crea los que el repositorio no tiene (antes se aseguraba cada uno primero: 1,7 s de los 3,4 s que quedaban), el contexto se comenta al mismo tiempo, y se importa solo si el modelo no tiene el issue.
- **Cerrar con su issue:** el PR y el issue se cierran a la vez, no uno después del otro.

### El tick

Desde el despliegue del 14 de noviembre, 20:12 UTC (12 ticks por repo):

|                                  | ticks                | p50    | p90    | GitHub, p50 | llamadas, p50 |
| -------------------------------- | -------------------- | ------ | ------ | ----------- | ------------- |
| Repo A, con portal y despliegues | 12 (1 con un agente) | 10,7 s | 32,1 s | 12,7 s      | 18            |
| Repo B                           | 12                   | 7,0 s  | 8,5 s  | 7,8 s       | 13            |

Del 7 al 14 de noviembre, el tick del repo A llegó a 43 s de mediana. Casi todo se iba en el paso del portal: de 9 a 16 listas de issues por tick, cuando antes era una. Lo arregló #565 («las listas de gh pasan el mega»), y desde su despliegue volvió a una lista y a 2 s. Nada avisó del salto: un presupuesto del tick en los logs lo hubiera mostrado el primer día.

### El aviso del tick

Ahora el tablero lo dice. Si la mediana de los últimos 6 ticks sin agentes de un repo pasa de 15 s o de 20 llamadas a GitHub, la barra de estado muestra _tick lento_. Al pasar el mouse dice cuál y cuánto, y _Runner_, que se abre desde el tick de esa barra, también. Son unas 3 horas de ticks: el salto del 7 de noviembre se hubiera visto esa misma tarde, y un tick lento suelto no lo dispara. `pnpm timings` lo marca con ⚠ debajo del repo. Se calcula con el final del log del tick que el tablero ya leía para el último tick, y solo cuando el log cambió.

### Los despliegues, después

La lectura de GitHub de cada repo (los releases y los PRs mergeados) ya se guardaba un minuto. Lo que tardaba era otra cosa:

- **Seguir un despliegue en curso:** mientras uno corría, cada vista de _Despliegues_ esperaba a que ronin le preguntara a GitHub por los runs de su tag (`listTagRuns`, 218 ms por request en promedio). La página pregunta cada 10 s mientras hay uno en curso. Ahora se sigue en segundo plano, como mucho cada 20 s por repo, y la vista no lo espera. Era la causa más probable del máximo de 32,6 s.
- **Lo pendiente:** `git log` y `git cherry` sobre la rama, en cada vista. Ahora se calcula una vez por lectura de GitHub.

Queda `repoPermission` (152 ms por request): es la relectura del acceso de la persona, que se guarda 10 minutos y la paga el primer request después. Se va a ver en `pnpm timings` cuando se despliegue.

### Archivos en el servidor, después

Los archivos de un PR ya se guardaban, y se servía lo anterior mientras se releían. Lo que se esperaba era la primera lectura de cada PR, 1 a 1,6 s con `getPrFiles` y `getDiffThreads`: un PR que nadie abrió en 30 minutos se olvida, y casi toda apertura de Archivos era la primera. Lo de cada persona (`/files/mine`), igual.

Ahora, al abrir la ficha de un PR, el servidor empieza a leer sus archivos y lo de la persona, sin que la página lo espere. Para cuando alguien abre Archivos, o decide, ya está. Solo se lee lo que no está guardado, así que tener la ficha abierta no suma lecturas a GitHub. Lo que cuesta: una lectura de los archivos por PR abierto, aunque no se abra Archivos.

En el PR grande del repo de juguete, contra GitHub y con el caché del servidor vacío:

|                                       | `/files`                    | `/files/mine`      |
| ------------------------------------- | --------------------------- | ------------------ |
| Sin abrir antes la ficha (como antes) | 2,63 s, 6 llamadas a GitHub | 2,01 s, 4 llamadas |
| 3 s después de abrir la ficha         | 19 ms, ninguna              | 5 ms, ninguna      |

La ficha no espera la lectura por adelantado. En la instalación se va a ver en el p90 de `/files` y `/files/mine` cuando se despliegue.

### El envío, después

Por la tailnet, nada delante del tablero comprimía: `tailscale serve` pasa todo como está. El JS iba entero, 782 KB, en cada carga: con `no-cache` y sin ETag, el navegador lo volvía a bajar cada vez. Y cada respuesta de la API iba igual, el snapshot cada pocos segundos y los archivos de un PR grande.

Ahora el servidor comprime lo que vale la pena, con brotli o gzip según lo que acepte el navegador. El JS y el CSS pedidos con su versión vigente quedan en la caché del navegador por un año: un build nuevo es otra URL. Medido en modo personal, local, con el repo de juguete:

|                                 | Sin comprimir | brotli                                                                 |
| ------------------------------- | ------------- | ---------------------------------------------------------------------- |
| El JS del tablero               | 804 KB        | 213 KB                                                                 |
| El CSS                          | 170 KB        | 27 KB                                                                  |
| `/files` del PR de 300 archivos | 1,58 MB       | 19 KB (el repo de juguete repite mucho; el código real comprime menos) |
| `/api/snapshot`                 | 3,2 KB        | 1,2 KB                                                                 |

Comprimir 1,5 MB de JSON lleva unos 20 ms. El JS se comprime una vez por versión: después sale en 1 ms. Con caché del navegador, abrir el tablero ya no baja el JS ni el CSS.

### El JS del tablero, después

Era un solo archivo con todo. Ahora el que abre el tablero (`assets/dashboard-<hash>.js`) trae el marco, Hoy y la página de un ítem. Despliegues, Exploraciones, Reuniones, Métricas, Pedidos, Ajustes y, en un ítem, Archivos y las fichas se cargan aparte, cada una cuando se abre. Para que abrirlas no espere, el navegador las pide en segundo plano cuando el tablero ya mostró el primer snapshot. Cada archivo lleva el hash de su contenido en el nombre y queda en la caché del navegador.

| `pnpm perf --bundle`                 | Antes                | Ahora                |
| ------------------------------------ | -------------------- | -------------------- |
| El JS al abrir                       | 785 KB (232 KB gzip) | 510 KB (159 KB gzip) |
| El resto, cada página cuando se abre | —                    | 284 KB (90 KB gzip)  |

Con `--cpu 4`, abrir el tablero pasa de 524 a 517 ms, y la mayor tarea de 145 a 128 ms. En red local el archivo llega enseguida igual. La diferencia va a ser mayor lejos del servidor, y en lo que el navegador compila antes de mostrar algo.

### Los presupuestos

`pnpm perf --fixed --budget` sobre el build de antes de #581, cuando Archivos dibujaba todo de una vez, falla: Archivos tarda 1,59 s y su mayor tarea, 1,1 s. Sobre el de ahora pasa, con margen:

|                                                 | Objetivo | Antes de #581 | Ahora                   |
| ----------------------------------------------- | -------- | ------------- | ----------------------- |
| Abrir el tablero                                | ≤ 1 s    | 171 ms        | 163 ms                  |
| Abrir el tablero, con caché                     | ≤ 300 ms | 156 ms        | 155 ms                  |
| Abrir un issue de la barra                      | ≤ 500 ms | 136 ms        | 129 ms                  |
| Abrir un PR por su enlace                       | ≤ 500 ms | 177 ms        | 187 ms                  |
| Archivos de un PR grande                        | ≤ 1 s    | ✗ 1,59 s      | 196 ms                  |
| Archivos: la mayor tarea                        | ≤ 200 ms | ✗ 1,11 s      | ninguna de más de 50 ms |
| Recorrer Archivos, 60 pantallas: la mayor tarea | ≤ 200 ms | 118 ms        | ninguna de más de 50 ms |

Con CPU 1×, 3 corridas. El CI los corre en cada PR, después de `pnpm build`: `pnpm perf --bundle --budget` y `pnpm perf --fixed --runs 3 --screens 60 --budget`.

## Lo que sigue

- **Medir lo desplegado:** la próxima vez que se despliegue, `pnpm timings` sobre la instalación para ver los clics, `/files`, `/files/mine` y `/api/deploys`, y volver a esta tabla.
