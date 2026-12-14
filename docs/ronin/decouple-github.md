# Desacoplar el tablero de GitHub: inventario (#970, etapa 1)

**Hecho (etapa 3): `src/platform/github/` ya no existe.** Lo que quedaba se movió o se borró: ver [La etapa 3](#la-etapa-3-sin-platformgithub) al final. El resto de esta página es el inventario y el plan de las etapas 1 y 2, como se escribieron.

Lo que usaba `src/platform/github/` fuera de esa carpeta y de los tests, con el método del contrato de código que lo reemplaza. Es el mapa para la etapa 2: pasar a los que llaman a la integración, un dominio por pull request.

Se contaron 113 archivos que importan algo de `src/platform/github/` (296 importaciones, 199 de valores y el resto de tipos). La mayor parte va al barril `github.ts`; después vienen `github-as-user.ts` (14 archivos), `login.ts` (`sameLogin`, 14), `pr-body.ts` (7) y `rate-limit*.ts` (4).

## Qué se agregó al contrato

El contrato de código (`src/platform/integrations/contract/code.ts`) habla de un **cambio** (un pull request en GitHub, un merge request en GitLab), con `ExternalRef` e `IdentityRef`. Lo nuevo:

- **Lo que trae un cambio** (`code-content.ts`, `ChangeContent`): `listChanges(project, filtro)`, `changeFiles(ref)` (archivos, con el diff y los shas de base y head), `changeCommits(ref)`, `commitFiles(project, sha)` y `fileAt(project, sha, path)`. Un cambio dice además si viene de un fork (`fromFork`), y uno listado, qué issues cierra (`closes`) y el commit de su merge (`mergeCommitSha`).
- **Su conversación** (`code-review.ts`, `ChangeConversation`): `discussion(ref)` da los comentarios, las reviews enviadas y los hilos sobre el diff, cada hilo con sus comentarios, si está resuelto y si quedó desactualizado. Para escribir, `commentAs(ref, persona, texto, lugar?)` (un comentario, sobre líneas o sobre un archivo), `reply`, `resolveThread`, `review` (aprobar, pedir cambios o comentar) y `closeChange`. Lo que escribe una persona recibe su identidad; con `null`, escribe la conexión. Aprobar y pedir cambios son siempre de una persona: con la cuenta de la conexión, `forbidden`.
- **Lo opcional**, cada cosa con su capacidad en `CodeCapabilities` y presente solo si la capacidad lo dice:

| Capacidad | Operación | Qué es |
|---|---|---|
| `pendingReview` | `pendingReviews` | La revisión pendiente de una persona: comentarios que se juntan y se envían de una vez |
| `viewedFiles` | `viewed` | Los archivos que una persona marcó como vistos |
| `reactions` | `reactions` | Las reacciones de ronin a un comentario (👀 al tomar un comando) |
| `ciJobs` | `ci` | Los checks fallidos con su log, volver a correrlos y las corridas de una rama o un tag |
| `publishReleases` | `releasePublishing` | Publicar un release de un tag |
| `nativeAutoMerge` (ya estaba) | `setAutoMerge` | El auto-merge propio |

Pasar a borrador se queda en el contrato base (`updateChange({ draft })`): GitLab también lo tiene. Los releases ya publicados se leen con `releases`, que ya estaba (#839).

GitHub lo implementa en `integrations/github/code/` con `GithubClient` (REST y GraphQL con nombre, sin el CLI `gh`), y la integración falsa en `integrations/fakes/code/`.

**Lo que pidieron los pull requests de la etapa 2** (el pull request «K», apilado sobre las escrituras de una persona en issues):

- **El cambio** dice su número (`number`, el de su clave: con `changeRef(project, number)` vuelve a su ref), cuándo se abrió (`createdAt`) y cuántos archivos cambia (`changedFiles`); `ListedChange` lo hereda. `ChangeFiles` dice quién lo abrió (`author`), sin otro `getChange`.
- **Un estado `error`** en `ChangeStatus`: ronin mismo no pudo decir (su review se rompió). Se ve entre los checks como uno fallido, como en GitHub.
- **Los releases** traen su título (`name`; sin uno, el tag) y su página (`url`), y `releases(project, since, { first })` da solo los últimos: ya no hace falta `publishRelease` para leer la URL de uno.
- **Los comentarios por su número:** `commentRef(project, número, onDiff?)` arma la ref de uno que un webhook o un agente nombra por número (GitHub numera aparte los de la conversación y los del diff), y `commentNumber(ref)` devuelve el número. `threadOf(ref, comentario)` da el hilo del diff de un comentario, y `threads(ref)` solo los hilos, sin la conversación ni las reviews. Un hilo se nombra por el número de su primer comentario: `threadOf(cambio, commentRef(project, n, true))`. La ref de un comentario es estable: el núcleo puede guardarla para reconocerlo después.
- **Reaccionar sin el cambio:** `reactions.react(on, comentario, reacción)` acepta el cambio o solo su proyecto (`ProjectRef`); GitHub encuentra el comentario por su id en el repositorio.
- **Los issues** dicen quién los abrió (`author`) y cuándo (`createdAt`), en GitHub, Linear y JIRA. Donde el tracker numera sus trabajos por repositorio, `workRef(project, número)` arma la ref como `changeRef`; en GitHub, `get` de un número que es de un pull request dice `not_found`. `closedWorks({ first, project })` da los cerrados hace poco, cada uno con la clave del cambio que lo cerró (`closedBy`). `openWorks` de GitHub lee por páginas hasta tener los que se piden (antes, una sola página de 100).
- **`issuesOf(repo)`** (`registry/issues-of.ts`), como `codeOf`: la integración de issues del workspace del repositorio, o la de GitHub de la instalación si no tiene una; `RepoIssues.work(n)` usa `workRef` cuando la integración lo tiene.
- **Al núcleo:** `sameLogin` y `loginKey` (`contract/login.ts`), lo que ronin escribe y lee en la descripción de un cambio (`contract/change-body.ts`: `HELP_FOOTER_MARKER`, `closingRefs`, las preguntas…) y la firma del modo personal para lo que no pasa por el outbox (`signedAs(actor, texto, persona?)`, `contract/signature.ts`). `platform/github/login.ts` y `pr-body.ts` los reexportan mientras alguien los importe.
- **Las capacidades al tablero:** el snapshot trae `capabilities`, las de la integración de código de cada repositorio (`codeCapabilities(repos)`), y el tablero las lee con `capabilitiesOfRepo(repo)`, para no ofrecer lo que la integración no tiene (Visto, una revisión pendiente).

Fuera del contrato, por decisión: los labels (leerlos, ponerlos o quitarlos) y asignar un cambio. ronin deja de usar labels; lo que decidía un label pasa al modelo.

**Hecho (L): ronin no usa labels.** Ni el contrato de issues (`NewWork` sin `labels`, `ExternalWork` sin `stacked`, y `blocked` opcional: GitHub Issues no lo dice), ni `platform/github/` (`labels.ts` y `config/labels.ts` borrados), ni los webhooks (`labeled` y `unlabeled` no despiertan nada). GitHub Issues refleja el estado solo cerrando el issue (nunca reabre uno cerrado), con un mapeo fijo, y la conexión pierde `states` y `blockedLabels`. Lo que decidía un label es del modelo: un issue directo y sus intentos, del trabajo (`TrackingIssue.direct` y `attempts`, en `domains/model/types.ts`); si ronin gestiona un issue, de que tenga trabajo (`openUnmanagedIssues`); apilar, de `works.options.stackPrs`, que la importación ya había traído (todavía sin control en el tablero); el bloqueo, de `blocks`, que el tablero muestra y destraba; el auto-merge y el estado del PR de un spec, de `pr_flags` (0073), y el issue de cada ficha de exploración, de `finding_issues` (migración 0075). La primera pasada después de actualizar trae una vez, por repo, lo que decían `ronin:auto-merge`, el estado del PR de un spec y `ronin:propuesta` (`labelsImported`); de ahí en adelante solo `listIssuesWithLabel`, `listOpenPrsForAutoMerge` y `legacySpecPrStates` leen un label, para esa importación. Linear y JIRA siguen mostrando un bloqueo con su etiqueta `ronin:blocked`: es del tracker, no de GitHub. Tampoco se leen los labels de las personas: la actividad de un issue (`WorkActivity`, Métricas) ya no trae `labels`, y Métricas dejó el desglose de los resueltos por tipo (`issueKind`), que salía de los labels `bug` y `feature`.

**Lo que escribe una persona en un issue** (`contract/issues.ts`): `createAs(trabajo, persona)`, `commentAs(ref, texto, persona)` y `close(ref, 'completed' | 'not_planned', persona)`, con `null` para la conexión, como en el contrato de código. `close` devuelve si lo cerró (ya cerrado: nada y `false`). Escribir como la persona depende de la capacidad `personWrites`: GitHub Issues la tiene (con la cuenta de «Mis cuentas», por el mismo `clientFor` del registro que usa el merge; `integrations/github/issues/person.ts`), y sin ella todo va con la cuenta de la conexión, sea quien sea la persona. Linear y JIRA no la tienen: «Mis cuentas» solo conecta GitHub, así que escriben con la key o el token de la conexión. Quien llama puede mirar `capabilities.personWrites` para dejar «a pedido de @persona» en el texto. La identidad es la de `personIdentity(login, repo)`, que con GitHub Issues es la misma cuenta que en el código.

## Cómo se prueba

- **La falsa** pasa la batería de lo nuevo (`contract-tests/code-change.ts`, con `code-content.ts`, `code-review.ts` y `code-extras.ts`) en cada configuración: con una app, una cuenta de servicio, el token del dev, sin auto-merge propio y sin nada de lo que es solo de GitHub. Es la que usan quienes llaman al contrato: el tablero, el tick y #497.
- **GitHub** se prueba con sus respuestas grabadas (`integrations/github/code/*.test.ts`): un `fetch` que contesta con JSON de la forma real de la API (los datos, inventados) y anota lo que se le pidió. Cada test mira la consulta (método, ruta, nombre de la operación GraphQL, variables, con qué token) y lo que la integración hace con la respuesta. No hay un GitHub con estado: el simulador de #501 sigue como estaba, con la batería de antes.
- **En la etapa 2**, cada pull request que pasa un dominio al contrato se prueba en el sandbox (#507) contra GitHub de verdad, en su repositorio de juguete, antes de mergearse.

## Inventario por dominio

«Lee» o «escribe»; «ronin» es la credencial de la conexión y «persona», el token de quien usa el tablero. La última columna es lo que lo reemplaza.

### Ítem

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/dashboard/items/detail.ts` | `getItemDiscussions` | Lee, ronin: la conversación, las reviews y los checks de un issue y su PR | `getChange` + `discussion` (PR); la del issue, contrato de issues |
| `apps/api/dashboard/items/github.ts` | `listOpenIssues` | Lee, ronin: los issues abiertos | Contrato de issues |
| | `listOpenPrsWithChecks` | Lee, ronin: los PRs abiertos con sus checks | `listChanges({ state: 'open' })` |
| | `listPrClosingIssues` | Lee, ronin: qué issues cierra cada PR | `listChanges(...).closes` |
| | `listRecentlyClosed` | Lee, ronin: lo cerrado hace poco | `listChanges({ state: 'closed' \| 'merged' })`; los issues, contrato de issues |
| `apps/api/dashboard/items/commits.ts` | `getPrCommits`, `getPrHead`, `MAX_PR_COMMITS` | Lee, ronin: los commits de un PR | `changeCommits`, `getChange` |
| | `getCommitFiles` | Lee, ronin: el diff de un commit | `commitFiles` |
| `apps/api/dashboard/items/service/context.ts` | `itemKindOf` | Si un número es issue o PR (GitHub los numera juntos) | Desaparece: la ref dice el `kind` |
| `apps/api/dashboard/items/new-issue.ts` | `createIssue` (persona) | Escribe, persona: crea un issue | `createAs(trabajo, persona)` del contrato de issues |
| `apps/api/dashboard/items/routes/presentation.ts`, `live-edit.ts` | `sameLogin` | Compara dos logins | `sameIdentity` |

### Archivos y diff

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/dashboard/items/files.ts` | `getPrFiles` | Lee, ronin: archivos y diff | `changeFiles` |
| | `getFileAt` | Lee, ronin: un archivo en un commit | `fileAt` |
| | `getDiffThreads` | Lee, ronin: los hilos del diff | `discussion().threads` |
| | `pendingReview` (persona) | Lee, persona: su revisión pendiente | `pendingReviews.pendingReview` (capacidad) |
| | `viewedFiles` (persona) | Lee, persona: lo que marcó como visto | `viewed.viewedFiles` (capacidad) |
| `apps/api/dashboard/items/files-actions.ts` | `commentOnDiff` | Escribe, persona: comenta en líneas | `commentAs(ref, persona, texto, { path, lines })` |
| | `replyToReviewComment` | Escribe, persona: responde en un hilo | `reply(ref, hilo, texto, persona)` |
| | `setThreadResolved` | Escribe, persona: resuelve un hilo | `resolveThread(ref, hilo, resuelto, persona)` |
| | `startReview`, `addReviewThread`, `addReviewReply`, `editReviewComment`, `deleteReviewComment`, `submitReview`, `discardReview` | Escribe, persona: la revisión pendiente | `pendingReviews.*` (capacidad) |
| | `setFileViewed` | Escribe, persona | `viewed.setFileViewed` (capacidad) |
| | `sameLogin` | | `sameIdentity` |
| `apps/dashboard/src/pages/item/files/*` | tipos `PrFile`, `DiffThread`, `PendingReview`, `PendingThread`, `PendingComment` | La forma de lo que devuelve la API | `ChangedFile`, `DiffThread`, `PendingReview`… del contrato, o tipos propios de la API |

### Review (del tablero y de ronin)

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/dashboard/items/decision.ts` | `pendingReview`, `startReview`, `addReviewThread`, `submitReview`, `discardReview` | Escribe, persona: aprobar o pedir cambios con lo pendiente | `pendingReviews.*`; sin la capacidad, `review(ref, { verdict, body, comments }, persona)` |
| | `closePr`, `closeIssue`, `commentOnIssue` | Escribe, persona | `closeChange(ref, persona)`, `commentAs`; el issue, contrato de issues |
| `domains/review/external.ts` | `listAllOpenExternalPrs` | Lee, ronin: PRs de personas | `listChanges` + `author` |
| | `listBotReviewThreads`, `listAllOpenReviewThreads` | Lee, ronin: hilos | `discussion().threads` |
| | `getLastReviewedShaFromGitHub` | Lee, ronin: el último commit que ronin revisó | `discussion().reviews` (las de ronin, su `commitSha`) |
| `domains/review/internal.ts`, `apps/api/tick/steps/review.ts` | `listAllOpenRoninPrs`, `getPullRequestStatus` | Lee, ronin | `listChanges({ branchPrefix: 'ronin/' })`, `getChange` |
| | `setReviewStatus` | Escribe, ronin: el estado `ronin/review` | `setStatus` |
| `domains/review/publish.ts` | `postReview` | Escribe, ronin: la review con sus comentarios | `review(ref, { verdict: 'comment', … }, null)` |
| | `resolveReviewThread`, `replyToComment` | Escribe, ronin | `resolveThread(…, null)`, `reply(…, null)` |
| `domains/review/prompts.ts` | `getPullRequestStatus`, `sameLogin` | Lee, ronin | `getChange`, `sameIdentity` |
| `domains/review/companion/daemon.ts`, `changes.ts` | `getPrFiles`, `getPrHead` | Lee, ronin | `changeFiles`, `getChange` |
| `scripts/review-dry-run.ts` | `listBotReviewThreads` | Lee, ronin | `discussion().threads` |
| `platform/quotas/gate.ts` | `setReviewStatus` | Escribe, ronin | `setStatus` |

### Acciones (del tablero y del agente)

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/dashboard/items/actions/link.ts` | `closePr`, `commentOnIssue` (persona) | Escribe, persona | `closeChange`, `commentAs`; el issue, contrato de issues |
| `apps/api/dashboard/items/actions/run.ts` | `rerunFailedChecks` (persona) | Escribe, persona: vuelve a correr lo que falló | `ci.rerunFailedChecks(ref, persona)` (capacidad) |
| | `closeIssue`, `commentOnIssue` (persona) | Escribe, persona | Contrato de issues |
| `apps/api/dashboard/items/actions/model.ts` | `addIssueLabels` | Escribe, ronin | Ya no se usa: ronin no usa labels (L) |
| `platform/actions/executors.ts` | `createPullRequest`, `setPullRequestBody`, `getPullRequestStatus` | Escribe y lee, ronin | `openChange`, `updateChange`, `getChange` |
| | `postIssueComment`, `replyToComment`, `resolveReviewThread` | Escribe, ronin | `comment` (con clave), `reply`, `resolveThread` |
| | `createIssue`, `getIssueBody`, `setIssueBody`, `addIssueAssignees` | | Contrato de issues |
| `platform/commands/mentions.ts` | `replyToComment` | Escribe, ronin | `reply` o `comment` |
| `platform/state/processed-comments.ts` | `addReaction`, `botReactedBefore` | Escribe y lee, ronin | `reactions.react`, `reactions.reactionsOf` (capacidad) |
| `platform/agents/agent-task.ts` | `postIssueComment` | Escribe, ronin | `comment` o contrato de issues |

### Tick y desarrollo

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/tick/tick.ts` | `listAllOpenRoninPrs` | Lee, ronin | `listChanges({ branchPrefix })` |
| `apps/api/tick/planner-deps.ts` | `getFailedChecks` | Lee, ronin: los checks fallidos con su log | `ci.failedChecks` (capacidad); `recordActionsExhausted` queda en quien llama |
| `apps/api/tick/steps/{issues,linked,plan-issue}.ts`, `domains/develop/slices/prompts.ts`, `domains/deploys/novedades/write.ts` | `getPullRequestStatus` | Lee, ronin | `getChange` |
| `apps/api/tick/steps/plan-issue.ts` | `getIssueBody`, `attemptCountFromLabels` | | Contrato de issues; los intentos, del modelo (L) |
| `apps/api/tick/steps/slice-pr.ts` | `retargetDependents` | Escribe, ronin: cambia la base de los PRs apilados | `listChanges({ base })` + `updateChange({ base })` |
| | `setPullRequestBody`, `setReviewStatus` | Escribe, ronin | `updateChange`, `setStatus` |
| | `listExternalOpenReviewThreads`, `listIssueComments` | Lee, ronin | `discussion()` |
| `apps/api/tick/steps/specs.ts`, `domains/spec/lifecycle.ts` | `listAssignedSpecPrs`, `handMergedSpecPr` | Lee, ronin: PRs de spec por rama y label | `listChanges({ branchPrefix })`; el label, al modelo (0073), y ya no se pone (L) |
| | `getSpecPathsFromPr` | Lee, ronin | `changeFiles` |
| | `markPrReady` | Escribe, ronin | `updateChange({ draft: false })` |
| | `mergeSpecPr` | Escribe, ronin | `merge(ref, null)`: con la conexión |
| | `commentOnSpecPr` | Escribe, ronin | `comment` (con clave) |
| | `setPrState`, `addIssueLabel`, `getIssueBody`, `setIssueBody` | Labels y descripción del issue | El estado del PR, al modelo (0073); los labels ya no se ponen (L); la descripción, contrato de issues |
| `apps/api/tick/steps/assign.ts` | `addIssueLabel` | | Ya no se usa: ronin no usa labels (L) |
| `domains/develop/auto-merge.ts` | `listOpenPrsForAutoMerge` | Lee, ronin | `listChanges` |
| | `mergePullRequest` | Escribe, ronin | `merge(ref, null, { overrideRules })`: con la conexión; `overrideRules` es el `--admin` de `mergeAsAdmin`. Después, `retargetDependents` con `listChanges({ base })` + `updateChange({ base })` |
| | `commentOnSpecPr` | Escribe, ronin | `comment` |
| | `addIssueLabel`, `removeIssueLabel` | El label `ronin:auto-merge` de un PR | Al modelo (0073); el label ya no se pone (L) |
| `domains/develop/autonomy/{changes,outcomes}.ts` | `getPrFileStatuses` | Lee, ronin | `changeFiles` |
| | `commentOnIssue` | Escribe, ronin | `comment` |
| `domains/develop/autonomy/improve.ts` | `createIssue` | | Contrato de issues |
| `domains/develop/conflicts-worker.ts` | `getPrHead` | Lee, ronin | `getChange` |
| `domains/develop/spike.ts` | `listOpenUnmanagedIssues` | | Contrato de issues |
| `domains/spec/pr.ts` | `createPullRequest` | Escribe, ronin | `openChange` |
| | `addIssueAssignees`, `roninAssignable` | Asigna el PR del spec | Al modelo (pull request aparte, abajo) |
| `domains/spec/issue.ts`, `issue-prototype*.ts` | `getIssueText`, `listIssueComments`, `getItemDiscussions`, `commentOnIssue`, `replyToComment` | La conversación de un issue | Contrato de issues; en un PR, `discussion` y `reply` |
| `domains/previews/{worker,preview/room}.ts` | `commentOnSpecPr` | Escribe, ronin | `comment` |
| `domains/previews/worker.ts`, `live-edit/{daemon,kept}.ts` | `getPrHead` | Lee, ronin | `getChange` |
| `domains/previews/preview/sweep.ts` | `listOpenPrHeads` | Lee, ronin | `listChanges` |

### Exploraciones

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `domains/explorations/pr.ts` | `createPullRequest`, `findOpenPrByHead`, `listOpenPrsByHeadPrefix`, `setPullRequestBody` | Escribe y lee, ronin | `openChange`, `listChanges({ branch \| branchPrefix })`, `updateChange` |
| | `listIssuesWithLabel` | | Al modelo, `finding_issues` (L); el label solo se lee una vez, para importarlo |
| `domains/explorations/pr-jobs.ts` | `listFileReviewComments` | Lee, ronin: los comentarios de cada ficha | `discussion().threads` |
| | `listOpenPrsByHeadPrefix`, `markPullRequestReady` | | `listChanges`, `updateChange({ draft: false })` |
| `domains/explorations/review.ts` | `listFileReviewComments` | Lee, ronin | `discussion().threads` |
| `domains/explorations/review-actions.ts` | `approvePr` (persona) | Escribe, persona | `review(ref, { verdict: 'approve' }, persona)` |
| | `commentOnFile` (persona) | Escribe, persona: comenta una ficha | `commentAs(ref, persona, texto, { path })` |
| | `commentOnIssue` (persona) | | `commentAs` o contrato de issues |
| `domains/explorations/approve.ts` | `getDiscussion`, `mergePullRequest` | Lee y escribe, ronin | `getChange` + `discussion`, `merge(ref, null)` |
| `domains/explorations/publish.ts` | `getDiscussion` | Lee, ronin | `discussion` |
| `domains/explorations/feedback.ts` | `listIssueComments` | Lee, ronin | `discussion().comments` |
| `domains/explorations/tracker.ts` | `createIssue`, `commentOnIssue`, `closeIssueNotPlanned` | | Contrato de issues |
| `domains/explorations/{board,comments}.ts` | `sameLogin` | | `sameIdentity` |

Hecho en la etapa 2 (E): lo del PR pasa por `domains/explorations/change.ts`, con `codeOf` y, para lo que escribe una persona, `personIdentity`; mergear va con la cuenta de la conexión, después de comprobar otra vez que el PR está aprobado. El número del PR es `ExternalChange.number`, y el de un comentario, `commentNumber` (lo que guardan los comentarios procesados y las respuestas). Los issues que la exploración cierra, comenta y lee (`tracker.ts`, el issue de un `/explore`) van por `numberedIssues(repo)` y `commentOnIssueAsRonin`, y `sameLogin` viene del núcleo (`contract/login.ts`). Queda en `platform/github/` crear el issue de una ficha (`createIssue`, sin labels desde L). Qué issue abrió cada ficha está en `finding_issues` (L); `listIssuesWithLabel` solo se usa para traer, una vez, los que tenían `ronin:propuesta`.

### Pedidos, portal y reuniones

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `domains/portal/progress.ts` | `getPrFileNames` | Lee, ronin | `changeFiles` |
| | `approvePr` (persona) | Escribe, persona | `review(ref, { verdict: 'approve' }, persona)` |
| | `addIssueLabel` | | Ya no se usa: ronin no usa labels (L) |
| `domains/portal/{cancel,team-close,team-conversation}.ts` | `closeIssueNotPlanned`, `getIssueAssignees`, `closeIssue`, `commentOnIssue` | Issues | Contrato de issues |
| `domains/meetings/{approve,read}.ts` | `createIssue`, `commentOnIssue`, `listOpenIssues`, `GithubUserError` | Issues | Contrato de issues |

### Despliegues y métricas

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `domains/deploys/deploy.ts` | `listMergedPrs` | Lee, ronin: lo mergeado desde el último release | `listChanges({ state: 'merged', base })` |
| | `listReleases` | Lee, ronin | `releases` (ya estaba) |
| | `createRelease` | Escribe, ronin | `releasePublishing.publishRelease` (capacidad) |
| `domains/deploys/follow.ts` | `listTagRuns` | Lee, ronin: las corridas del tag | `ci.runsOf(project, tag)` (capacidad) |
| `domains/deploys/novedades/write.ts` | `getPullRequestStatus`, `closingRefs` | Lee, ronin | `getChange`; `closingRefs` es texto del núcleo |
| `domains/deploys/board.ts`, `domains/metrics/{compute,read}.ts` | `sameLogin` | | `sameIdentity` |

### Webhooks

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `apps/api/webhooks/handler.ts` | `getPrHead` | Lee, ronin | `getChange` |
| `apps/api/webhooks/events.ts` | `sameLogin` | | `sameIdentity` |

Los webhooks son de GitHub por naturaleza (su firma y sus eventos): lo que reciben se traduce a eventos del contrato en la integración; ese paso queda fuera de esta etapa.

### Login, cuentas y credenciales: fuera del contrato de código

| Archivo | Función | Por qué queda fuera |
|---|---|---|
| `domains/access/my-accounts.ts` | `githubFetch` (`GET /user`) | Comprueba el token de una cuenta: es la conexión de la persona, la etapa del login (#970, paso 4) |
| `domains/workspaces/integrations.ts` | `githubFetch` (`/installation/repositories`) | Los repositorios de una conexión al configurarla: es del registro de conexiones |
| `domains/workspaces/github-app.ts`, `domains/deploys/novedades/media.ts` | `api.github.com` fijo | La app de GitHub y las imágenes de las novedades; la URL configurable es de #497 |
| `platform/agents/agent-task.ts` | `mintReadToken` | Credenciales del agente: la integración da el token, no el contrato de código |
| `domains/spec/pr.ts` | `roninAssignable` | Configuración de la app de GitHub |

### Lo que no es de GitHub

- `pr-body.ts` (`closingRefs`, `withDashboardFooter`, `questionsIn`, `openQuestions`, `issueQuestions`, `withWorkReference`, `HELP_FOOTER_MARKER`, `WORK_REF_MARKER`): arman y leen el texto de ronin. Ya están en el núcleo, tal como estaban (`contract/change-body.ts`).
- `rate-limit.ts`, `rate-limit-headers.ts`, `run-memo.ts` (`withGithubMemo`), `isTransientGhError`: la plomería del cliente viejo. Se van con él.
- `login.ts` (`sameLogin`): comparar dos cuentas es `sameIdentity` (`contract/common.ts`); comparar dos logins, `sameLogin`, ya en el núcleo (`contract/login.ts`).

## La etapa 2 en pull requests paralelos

Antes, un pull request chico, la base de los demás (`decouple-github-code-of`). Los demás la usan y no tocan `src/platform/github/`; ese código se borra al final, cuando nadie lo importa.

### La base: `codeOf` y la persona del tablero

En `src/platform/integrations/registry/code-of.ts`:

- **`codeOf(repo: string): Promise<RepoCode>`:** la integración de código del repositorio. La conexión es la de código del workspace del repositorio; si su workspace no tiene una (o el repositorio todavía no está en uno), la de GitHub de la instalación, como `identities.ts`. El adaptador sale del registro (`resolveIntegration(connectionId, 'code')`), que lo arma una vez por conexión y lo guarda mientras dura el proceso; de qué conexión es un repositorio se vuelve a leer al minuto (`forgetCodeOf()` lo olvida antes). Sin ninguna, `not_found`.
- **`RepoCode`:** `{ connectionId, integration, site, code, project, change(number) }`. `code` es el `CodeIntegration`; `project`, el `ProjectRef` del repositorio; `change(7)`, la referencia del pull request 7 (`code.changeRef(project, 7)`, nuevo en el contrato), para los que hoy tienen un número.
- **`personIdentity(login: string, repo: RepoCode): Promise<IdentityRef>`:** quién es la persona del tablero (`session.login`, su usuario en ronin) en esa integración: la cuenta que conectó en «Mis cuentas» (`person_accounts`, en el sitio de la conexión), con su id y su login. En modo personal, sin una conectada, es la cuenta de la conexión, que es la del dev. Sin ninguna, `unauthorized` con `NOT_CONNECTED` («conecta tu cuenta en Ajustes → Perfil → Mis cuentas»).
- **Los errores en el tablero:** `onError` (`platform/http/middleware.ts`) contesta un `IntegrationError` con su mensaje y un estado: `unauthorized` 409 (como `GithubUserError` con `reconnect`), `forbidden` 403, `not_found` 404, `conflict` 409, `rate_limited` 429 y `transient` 502. Los demás códigos son de ronin: 500.

Una ruta del tablero escribe como la persona así:

```ts
const repo = await codeOf(entry.repo);
const as = await personIdentity(c.env.session.login, repo);
await repo.code.commentAs(repo.change(number), as, body, { path, lines });
```

**El token de la sesión y `PersonTokens` son el mismo.** El tablero ya no entra con GitHub: desde #617 el login es de ronin, y lo que hace en GitHub como la persona va con la cuenta que conectó en «Mis cuentas». La sesión lleva ese token (`connectedGithubToken`, por el usuario de ronin, en `apps/api/http/tailnet.ts`; en modo personal, el del dev si no conectó otro), y `PersonTokens` (`connectedTokens`) da el mismo: `personGithubToken`, de `person_accounts`, del mismo usuario. Lo que no coincidía era cómo se llega al usuario desde la identidad: el registro lo buscaba en `identity_accounts`, donde «Mis cuentas» guarda el login en minúsculas (`linkGithub`), así que una cuenta con mayúsculas en el login no se encontraba. Ahora `store.person` busca primero en `person_accounts` por el id de la cuenta, que es lo que da `personIdentity`. El respaldo de `dashboard_tokens`, del login con GitHub, se borró con su tabla en la etapa 3 (`0076_drop_dashboard_tokens`): `PersonTokens` es ahora `connectedTokens`, solo la cuenta de «Mis cuentas».

### Mergear con la cuenta de la conexión

Decidido: lo que ronin mergea hoy con su token (el auto-merge tras la review interna, aprobar una exploración, el PR de un spec aprobado) mergea con la cuenta de la conexión. `merge(ref, as, opts)` acepta `as = null`, como las demás escrituras: con `null` va con la credencial de la conexión; con una persona, con la suya. El gate de aprobación sigue siendo del núcleo, en quien llama (`mergePullRequest` exige la aprobación en GitHub o la de ronin sobre el head actual). Pasar como persona la cuenta propia de la conexión sigue siendo `forbidden`: eso es `null`.

`--admin` es `MergeOptions.overrideRules`. `gh pr merge` sin `--admin` se niega a mergear un PR que las reglas de la rama bloquean; la API REST, en cambio, lo mergea sin preguntar si la cuenta puede saltarse las reglas. Para no cambiar lo que pasa hoy, GitHub dice `conflict` sin intentarlo si el PR está bloqueado (`mergeable_state: blocked`) y no se pidió `overrideRules`. Con una GitHub App, saltarse las reglas exige que la App esté en la lista de las que pueden hacerlo (*bypass list*) del ruleset de la rama; con la protección clásica, una App no puede.

| PR | Qué pasa | Archivos |
|---|---|---|
| A. Archivos | Archivos y diff, commits, revisión pendiente y vistos | `apps/api/dashboard/items/{files,files-actions,commits}.ts`, `apps/dashboard/src/pages/item/files/*` (tipos) |
| B. Ítem | La conversación del ítem, la decisión, las acciones del tablero | `apps/api/dashboard/items/{detail,github,decision,new-issue}.ts`, `items/service/context.ts`, `items/actions/{link,run,model}.ts`, `items/routes/presentation.ts`, `dashboard/live-edit.ts` |
| C. Review de ronin | Leer hilos y publicar la review | `domains/review/{external,internal,publish,prompts}.ts`, `domains/review/companion/*`, `apps/api/tick/steps/review.ts`, `platform/quotas/gate.ts`, `scripts/review-dry-run.ts` |
| D. Tick y specs | Pasos del tick, specs, slices, auto-merge | `apps/api/tick/{tick,planner-deps}.ts`, `apps/api/tick/steps/{issues,linked,plan-issue,slice-pr,specs,assign}.ts`, `domains/develop/*`, `domains/spec/*` |
| E. Exploraciones | El PR de exploración, sus fichas y su aprobación | `domains/explorations/*` |
| F. Despliegues y métricas | Releases, corridas del tag, lo mergeado | `domains/deploys/*`, `domains/metrics/{compute,read}.ts` |
| G. Portal y reuniones | El PR de un pedido y los issues | `domains/portal/*`, `domains/meetings/*` |
| H. Previews y webhooks | El head de un PR | `domains/previews/*`, `apps/api/webhooks/{handler,events}.ts` |
| I. Acciones del agente | Ejecutores, menciones, reacciones | `platform/actions/executors.ts`, `platform/commands/mentions.ts`, `platform/agents/agent-task.ts`, `platform/state/processed-comments.ts` |

Ningún archivo está en dos filas. Lo que es de issues (crear, cerrar, labels, la descripción del issue) va por el contrato de issues en cada uno de esos pull requests; las escrituras de una persona en el contrato de issues (crear, comentar o cerrar un issue con su token) son una ampliación aparte (J: `createAs`, `commentAs` y `close`), que B, G y E usan en un pull request de seguimiento.

## Lo dudoso

- **Labels en pull requests.** `ronin:auto-merge` (auto-merge), el estado del PR de spec (`setPrState`) y el asignado del PR de spec no están en el contrato de código: GitLab tiene labels, pero ronin no guarda su estado ahí. Hecho: están en el modelo de ronin (0073), y desde L ronin tampoco los pone.
- **Con qué token se mergea.** Decidido: con la cuenta de la conexión (arriba, «Mergear con la cuenta de la conexión»).
- **Claves de idempotencia.** `postReview`, `replyToComment` y `resolveReviewThread` de ronin no llevan clave en el contrato (`review`, `reply`). Un reintento podría duplicar una review; hoy pasa lo mismo con `gh`.
- **Más llamadas al abrir un ítem.** `getItemDiscussions` era una consulta; ahora son `getChange`, `discussion` (que lee todos los comentarios, no los últimos 50) y la del issue. Puede hacer falta un caché o una lectura combinada si la latencia del tablero (#368) sube. En B van todas a la vez: el PR (`getChange` y `discussion`), sus archivos (la lectura de Archivos, que abrir la página ya pide, así que es una sola) y el issue (`numberedIssues(repo)`: el tracker si numera por repositorio, si no los issues de GitHub del código; `get` y sus comentarios); todo queda en el caché del ítem como antes. La barra lateral suma dos `listChanges` (cerrados y mergeados) y `closedWorks` (de `numberedIssues`) en lugar de la consulta de los cerrados de GitHub.
- **El token de la persona.** Resuelto: es el mismo (arriba, en la base).
- **Comentar un archivo sin líneas en una review.** GitHub no deja comentarios de archivo dentro de `POST /reviews`: en `ReviewInput` los comentarios llevan líneas, y uno de archivo se escribe con `commentAs` o en la revisión pendiente.

## La etapa 3: sin `platform/github/`

Dos pull requests. El primero borra el respaldo del login con GitHub: `PersonTokens` es solo la cuenta de «Mis cuentas» (`connectedTokens`), y la tabla `dashboard_tokens` se borra (`0076_drop_dashboard_tokens`). El segundo borra `src/platform/github/`: nada lo importa, y lo que se usaba fuera fue a su lugar.

| Qué | De | A |
|---|---|---|
| El límite de la API en las respuestas y en el registro de cuotas | `rate-limit.ts`, `rate-limit-headers.ts` | `integrations/github/` (sin `noteGhRateLimit`: era del CLI `gh`) |
| `githubFetch` y `parseRepo` (comprobar un token en «Mis cuentas» y Ajustes) | `rest.ts` | `integrations/github/rest.ts` |
| El token de lectura del agente (`mintReadToken`, para `gh` dentro de su corrida) | `read-token.ts` | `integrations/github/read-token.ts`: una credencial de GitHub para el agente, no del contrato. El agente recibe lo mismo (`GH_TOKEN`) |
| `Comment`, `CommentThread`, `CommentKind` | `github.ts` | `commands/comment.ts`, donde ya estaban |
| `PullRequestStatus` en `platform/` | `checks.ts` | `git/worktree.ts` (`OpenHead`: los barridos solo leen la rama); en los dominios, `domains/model/types.ts` |
| `PrFile` | `pr-files.ts` | `ChangedFile` del contrato (`code-content.ts`) |
| `sameLogin`, `closingRefs`, `withWorkReference`, `HELP_FOOTER_MARKER` | `login.ts`, `pr-body.ts` (reexportaban) | `contract/login.ts`, `contract/change-body.ts` |
| Los issues abiertos del tablero (`listOpenIssues`, `gh issue list`) | `snapshot.ts` | `openWorks` del contrato de issues (`numberedIssues`), hasta 500 |
| El issue de una ficha de exploración (`createIssue`, `gh issue create`) | `issues.ts` | `createAs(…, null)` del contrato de issues, firmado con `signedAs` |
| `isTransientGhError` en el paso del issue | `gh-call.ts` | Nada: solo reconocía los errores de `gh` y de `ghApi`, que ya nadie lanza. Lo pasajero es `IntegrationError` `transient` o `rate_limited` |
| La memoria de una corrida (`withGithubMemo`) y los comentarios que trae un webhook (`EventComment`, `commentOf`) | `run-memo.ts` | Nada: solo los leía el cliente viejo (`eventCommentsFor`, `memoized`). Las menciones se leen por el contrato |
| Los envoltorios de `gh` que salteaba la medida (`gh`, `ghApi`, `memoized`…) | `timing.ts` | Quedan `githubFetch` y los de `timing.ts` |

**Las importaciones de labels** (0073 y 0075) siguen, porque desde el código no se sabe si ya corrieron en vivo: las de auto-merge (`ronin:auto-merge`), del estado de un pull request de spec (`ronin:ready`…) y de las fichas (`ronin:propuesta`). Los labels no son del contrato, así que leen con el cliente REST de la conexión de GitHub del repositorio (`integrations/github/legacy-labels.ts`: `githubClientOf`, `openPullsWithLabels`, `labelsOf`, `issuesWithLabel`) en lugar de `gh`. Un repositorio cuyo código no está en GitHub nunca tuvo esos labels: no trae nada. Los pull requests de spec de ronin se reconocen por la cuenta de la conexión (asignados a ella o, como GitHub App, escritos por ella), no por `RONIN_GITHUB_LOGIN`.
