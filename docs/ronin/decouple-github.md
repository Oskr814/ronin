# Desacoplar el tablero de GitHub: inventario (#970, etapa 1)

Lo que usa hoy `src/platform/github/` fuera de esa carpeta y de los tests, con el método del contrato de código que lo reemplaza. Es el mapa para la etapa 2: pasar a los que llaman a la integración, un dominio por pull request.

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
| `apps/api/dashboard/items/new-issue.ts` | `createIssue` (persona) | Escribe, persona: crea un issue | Contrato de issues (escrituras de una persona: después) |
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
| `apps/api/dashboard/items/actions/model.ts` | `addIssueLabels` | Escribe, ronin | Contrato de issues |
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
| `apps/api/tick/steps/plan-issue.ts` | `getIssueBody`, `attemptCountFromLabels` | | Contrato de issues y modelo |
| `apps/api/tick/steps/slice-pr.ts` | `retargetDependents` | Escribe, ronin: cambia la base de los PRs apilados | `listChanges({ base })` + `updateChange({ base })` |
| | `setPullRequestBody`, `setReviewStatus` | Escribe, ronin | `updateChange`, `setStatus` |
| | `listExternalOpenReviewThreads`, `listIssueComments` | Lee, ronin | `discussion()` |
| `apps/api/tick/steps/specs.ts`, `domains/spec/lifecycle.ts` | `listAssignedSpecPrs`, `handMergedSpecPr` | Lee, ronin: PRs de spec por rama y label | `listChanges({ branchPrefix })`; el label, al modelo (dudoso, abajo) |
| | `getSpecPathsFromPr` | Lee, ronin | `changeFiles` |
| | `markPrReady` | Escribe, ronin | `updateChange({ draft: false })` |
| | `mergeSpecPr` | Escribe, ronin | `merge(ref, persona)` (dudoso, abajo) |
| | `commentOnSpecPr` | Escribe, ronin | `comment` (con clave) |
| | `setPrState`, `addIssueLabel`, `getIssueBody`, `setIssueBody` | Labels y descripción del issue | Modelo y contrato de issues |
| `apps/api/tick/steps/assign.ts` | `addIssueLabel` | | Contrato de issues |
| `domains/develop/auto-merge.ts` | `listOpenPrsForAutoMerge` | Lee, ronin | `listChanges` |
| | `mergePullRequest` | Escribe, ronin | `merge(ref, persona)` (dudoso, abajo) |
| | `commentOnSpecPr` | Escribe, ronin | `comment` |
| | `addIssueLabel`, `removeIssueLabel` | El label `ronin:auto-merge` de un PR | Al modelo (dudoso, abajo) |
| `domains/develop/autonomy/{changes,outcomes}.ts` | `getPrFileStatuses` | Lee, ronin | `changeFiles` |
| | `commentOnIssue` | Escribe, ronin | `comment` |
| `domains/develop/autonomy/improve.ts` | `createIssue` | | Contrato de issues |
| `domains/develop/conflicts-worker.ts` | `getPrHead` | Lee, ronin | `getChange` |
| `domains/develop/spike.ts` | `listOpenUnmanagedIssues` | | Contrato de issues |
| `domains/spec/pr.ts` | `createPullRequest` | Escribe, ronin | `openChange` |
| | `addIssueAssignees`, `roninAssignable` | Asigna el PR del spec | Fuera del contrato (dudoso, abajo) |
| `domains/spec/issue.ts`, `issue-prototype*.ts` | `getIssueText`, `listIssueComments`, `getItemDiscussions`, `commentOnIssue`, `replyToComment` | La conversación de un issue | Contrato de issues; en un PR, `discussion` y `reply` |
| `domains/previews/{worker,preview/room}.ts` | `commentOnSpecPr` | Escribe, ronin | `comment` |
| `domains/previews/worker.ts`, `live-edit/{daemon,kept}.ts` | `getPrHead` | Lee, ronin | `getChange` |
| `domains/previews/preview/sweep.ts` | `listOpenPrHeads` | Lee, ronin | `listChanges` |

### Exploraciones

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `domains/explorations/pr.ts` | `createPullRequest`, `findOpenPrByHead`, `listOpenPrsByHeadPrefix`, `setPullRequestBody` | Escribe y lee, ronin | `openChange`, `listChanges({ branch \| branchPrefix })`, `updateChange` |
| | `listIssuesWithLabel` | | Contrato de issues |
| `domains/explorations/pr-jobs.ts` | `listFileReviewComments` | Lee, ronin: los comentarios de cada ficha | `discussion().threads` |
| | `listOpenPrsByHeadPrefix`, `markPullRequestReady` | | `listChanges`, `updateChange({ draft: false })` |
| `domains/explorations/review.ts` | `listFileReviewComments` | Lee, ronin | `discussion().threads` |
| `domains/explorations/review-actions.ts` | `approvePr` (persona) | Escribe, persona | `review(ref, { verdict: 'approve' }, persona)` |
| | `commentOnFile` (persona) | Escribe, persona: comenta una ficha | `commentAs(ref, persona, texto, { path })` |
| | `commentOnIssue` (persona) | | `commentAs` o contrato de issues |
| `domains/explorations/approve.ts` | `getDiscussion`, `mergePullRequest` | Lee y escribe, ronin | `getChange` + `discussion`, `merge(ref, persona)` |
| `domains/explorations/publish.ts` | `getDiscussion` | Lee, ronin | `discussion` |
| `domains/explorations/feedback.ts` | `listIssueComments` | Lee, ronin | `discussion().comments` |
| `domains/explorations/tracker.ts` | `createIssue`, `commentOnIssue`, `closeIssueNotPlanned` | | Contrato de issues |
| `domains/explorations/{board,comments}.ts` | `sameLogin` | | `sameIdentity` |

### Pedidos, portal y reuniones

| Archivo | Función | Qué hace | Contrato |
|---|---|---|---|
| `domains/portal/progress.ts` | `getPrFileNames` | Lee, ronin | `changeFiles` |
| | `approvePr` (persona) | Escribe, persona | `review(ref, { verdict: 'approve' }, persona)` |
| | `addIssueLabel` | | Contrato de issues |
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

- `pr-body.ts` (`closingRefs`, `withDashboardFooter`, `questionsIn`, `openQuestions`, `issueQuestions`, `withWorkReference`, `HELP_FOOTER_MARKER`, `WORK_REF_MARKER`): arman y leen el texto de ronin. Se mueven al núcleo tal como están.
- `rate-limit.ts`, `rate-limit-headers.ts`, `run-memo.ts` (`withGithubMemo`), `isTransientGhError`: la plomería del cliente viejo. Se van con él.
- `login.ts` (`sameLogin`): comparar dos cuentas es `sameIdentity` (`contract/common.ts`).

## La etapa 2 en pull requests paralelos

Antes, un pull request chico: una función que da la integración de código de un repositorio (`codeOf(repo)`, sobre `resolveIntegration(connectionId, 'code')` y los proyectos del workspace) y la identidad de quien usa el tablero en esa conexión. Los demás la usan y no tocan `src/platform/github/`; ese código se borra al final, cuando nadie lo importa.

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

Ningún archivo está en dos filas. Lo que es de issues (crear, cerrar, labels, la descripción del issue) va por el contrato de issues en cada uno de esos pull requests; las escrituras de una persona en el contrato de issues (crear o cerrar un issue con su token) son una ampliación aparte, que necesitan B, G y E.

## Lo dudoso

- **Labels en pull requests.** `ronin:auto-merge` (auto-merge), el estado del PR de spec (`setPrState`) y el asignado del PR de spec no están en el contrato de código: GitLab tiene labels, pero ronin no debería guardar su estado ahí. La propuesta es pasarlos al modelo antes de migrar D.
- **Con qué token se mergea.** `mergePullRequest` y `mergeSpecPr` mergean hoy con el token de ronin (a veces con `--admin`); el contrato pide `merge(ref, persona)`. El auto-merge tras la review interna (#374) y la aprobación de una exploración tienen que decir a nombre de qué persona mergean.
- **Claves de idempotencia.** `postReview`, `replyToComment` y `resolveReviewThread` de ronin no llevan clave en el contrato (`review`, `reply`). Un reintento podría duplicar una review; hoy pasa lo mismo con `gh`.
- **Más llamadas al abrir un ítem.** `getItemDiscussions` era una consulta; ahora son `getChange`, `discussion` (que lee todos los comentarios, no los últimos 50) y la del issue. Puede hacer falta un caché o una lectura combinada si la latencia del tablero (#368) sube.
- **El token de la persona.** El tablero usa el token de su sesión de GitHub; la integración pide `clientFor(persona)` (`PersonTokens`). Hay que confirmar que los dos son el mismo antes de migrar A y B.
- **Comentar un archivo sin líneas en una review.** GitHub no deja comentarios de archivo dentro de `POST /reviews`: en `ReviewInput` los comentarios llevan líneas, y uno de archivo se escribe con `commentAs` o en la revisión pendiente.
