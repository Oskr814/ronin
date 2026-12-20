# La descripción del pull request como introducción: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que la descripción de un pull request de ronin se lea en un minuto: qué entrega, qué hay que mirar y cómo se verificó, sin el detalle que ya está en el diff.

**Architecture:** la descripción la escribe el agente según `PR_BODY_RULE`; cambian esa regla, las skills que nombran sus secciones y el tablero, que las busca por título. No se recorta nada en código: el largo es una guía para el agente.

**Tech Stack:** TypeScript, React, Vitest; skills en markdown.

**Spec:** https://github.com/Oskr814/ronin/issues/740

## Global Constraints

- Secciones nuevas, en este orden: `## Qué entrega`, `## Para revisar`, `## Fuera de alcance`, `## Cómo se verificó`. Solo la primera y la última van siempre; una sin nada que decir no aparece.
- `## Preguntas` (review interna) va justo antes de `## Cómo se verificó`.
- «Cómo probar» sigue plegado en un `<details>`, al final de todo, con el mismo formato de Datos, Pasos y Script de datos, con template o sin él.
- Guía de largo: unos 1.500 caracteres, sin contar «Cómo probar» ni lo fijo del template.
- Con template: sus títulos, orden, checklist e idioma; el contenido sigue las mismas reglas.
- Los pull requests que ya existen se ven como ahora.
- Repositorio público: solo ejemplos inventados (`northwind/shoppingcart`).
- El trabajo va en el worktree `ronin-wt-740`, rama `pr-body-740`; nada toca la instalación en vivo.

## Review Focus

1. Template con «Preguntas» seguidas de «Cómo probar»: hoy los pasos numerados se leen como preguntas. Deben salir solo las preguntas (Tarea 2).
2. Pull request abierto con las secciones viejas: se sigue viendo por secciones, con «Decisiones propias» destacada (Tarea 2).
3. La review interna actualiza un pull request viejo: anota en la sección que ya tiene, sin sumar otra (Tarea 3).
4. Un cambio sin nada para revisar: no aparece «Para revisar» ni «Ninguna.» (Tarea 1).
5. Lo que no se probó no se pierde al acortar (Tarea 1).

---

### Task 1: La regla de la descripción

**Files:**
- Modify: `src/platform/agents/prompts.ts:43-77`
- Modify: `src/domains/develop/slices/prompts.ts:236` (las capturas)
- Test: `src/platform/agents/prompts.test.ts`, `src/domains/develop/slices/__tests__/prompts.test.ts`

**Interfaces:**
- Produces: `PR_BODY_SECTIONS = ['Qué entrega', 'Para revisar', 'Fuera de alcance', 'Cómo se verificó'] as const`. `PR_BODY_RULE` y `TEST_STEPS_TITLE` conservan nombre y tipo.

- [ ] **Step 1: Escribir los tests que fallan** en `prompts.test.ts`. En el test de «Cómo probar», la última aserción (antes de «Decisiones propias») se quita. En el del template, `'"## Decisiones propias"'` pasa a `'"## Para revisar"'`. Se suman:

```ts
it('is a first introduction: what it delivers, with no file paths or repetition', () => {
  expect(PR_BODY_RULE).toContain('a first introduction to the pull request');
  expect(PR_BODY_RULE).toContain('No file paths');
  expect(PR_BODY_RULE).toContain('about 1,500 characters');
  expect(PR_BODY_RULE).toContain('leave out a section with nothing to say');
  expect(PR_BODY_RULE).not.toContain('"Ninguna."');
  expect(PR_BODY_RULE).not.toContain('Decisiones propias');
});

it('always says what was not verified', () => {
  expect(PR_BODY_RULE).toContain('always say what you did not verify');
});

it('keeps the contents of a template short too', () => {
  const template = PR_BODY_RULE.slice(PR_BODY_RULE.indexOf('If this repo has a pull request template'));
  expect(template).toContain('the same rules on length and content');
});
```

- [ ] **Step 2: Correrlos.** `pnpm vitest run src/platform/agents/prompts.test.ts` → FAIL en los nuevos.

- [ ] **Step 3: Reescribir `PR_BODY_SECTIONS` y `PR_BODY_RULE`**, con las frases que piden los tests y estas reglas:
  - Al empezar, para ambos casos (con template y sin él): es *a first introduction to the pull request*, para entender en un minuto qué entrega y qué mirar; *about 1,500 characters*, menos en un cambio chico, sin contar «Cómo probar» ni lo fijo del template. *No file paths*, ni inventarios de clases, funciones, migraciones o tests; se nombra algo del código solo si el cambio no se entiende sin eso. No repetir el issue, el spec ni otra sección. Lo que se deja fuera no se pliega ni se mueve.
  - `## Qué entrega`: una o dos frases y hasta 5 puntos con lo que ahora se puede hacer o se comporta distinto. Las capturas van aquí.
  - `## Para revisar`: solo lo que una persona podría querer distinto (un comportamiento, un riesgo, algo por confirmar), una línea cada uno. Las decisiones menores de implementación no van.
  - `## Fuera de alcance`: lo que se vio y se dejó, una línea cada uno.
  - `## Cómo se verificó`: una o dos líneas, y *always say what you did not verify*; termina con «Cómo probar», cuyo texto actual (Datos, Pasos, Script de datos) no cambia.
  - Template: el texto de #990 se mantiene, más *the same rules on length and content* dentro de cada sección. Después del template, solo «Para revisar», si hay algo, y «Cómo probar».
  - Se conservan la prohibición de `Closes #N` y la regla del tono.
  - Actualizar los comentarios de las líneas 43-55.

- [ ] **Step 4: Las capturas.** En `slices/prompts.ts:236`, `bajo "## Qué cambió"` pasa a `bajo "## Qué entrega" (o la sección de capturas del template del repositorio)`.

- [ ] **Step 5: Correr** `pnpm vitest run src/platform/agents/prompts.test.ts src/domains/develop/slices/__tests__/prompts.test.ts` → PASS.

- [ ] **Step 6: Commit:** `La descripción del pull request es una introducción corta (#740)`

### Task 2: El tablero y la lectura de las preguntas

**Files:**
- Modify: `src/apps/dashboard/src/pages/item/components/Doc/PrBody.tsx:4-10`
- Modify: `src/platform/integrations/contract/change-body.ts` (`questionsSection`)
- Test: `src/apps/dashboard/src/pages/item/Item.test.tsx`, `src/platform/integrations/contract/change-body.test.ts`

**Interfaces:**
- Consumes: los títulos de `PR_BODY_SECTIONS` (Tarea 1). `PrBody.tsx` mantiene su propia lista, como hoy.

- [ ] **Step 1: Test del tablero.** Con el mismo `show({ detail: detail({ pr: doc({...}) }) })` del test de «Preguntas» y `body = '## Qué entrega\nEl teléfono en la ficha.\n\n## Para revisar\n- Se ve también en el listado.\n\n## Cómo se verificó\nTests.'`: los `.psec h3` son `['Qué entrega', 'Para revisar', 'Cómo se verificó']` y `.psec.decis h3` es `'Para revisar'`. Los tests con «Decisiones propias» se quedan como están: cubren los pull requests viejos.

- [ ] **Step 2: Test de las preguntas.**

```ts
it('stops at the folded «Cómo probar», whose steps are not questions', () => {
  const body =
    '## Preguntas\n1. ¿Se cobra el envío?\n\n<details><summary>Cómo probar</summary>\n\n**Pasos:**\n1. Abrir /pedidos.\n\n</details>';
  expect(questionsIn(body)).toEqual([{ text: '¿Se cobra el envío?', options: [] }]);
  expect(openQuestions(body)).toBe('1. ¿Se cobra el envío?');
});
```

- [ ] **Step 3: Correrlos.** `pnpm vitest run src/platform/integrations/contract/change-body.test.ts src/apps/dashboard/src/pages/item/Item.test.tsx` → FAIL en los dos nuevos.

- [ ] **Step 4: Implementar.** En `PrBody.tsx`, sumar `'Qué entrega'` y `'Para revisar'` a `PR_SECTIONS`, y `'Para revisar'` a `STANDS_OUT`, sin quitar los viejos. En `questionsSection`, la sección termina también en una línea que empieza con `<details>`.

- [ ] **Step 5: Correr lo mismo** → PASS.

- [ ] **Step 6: Commit:** `El tablero muestra las secciones nuevas, y los pasos de «Cómo probar» no son preguntas (#740)`

### Task 3: Las skills

**Files:**
- Modify: `plugin/skills/fix-findings/SKILL.md` (pasos 2 y 6)
- Modify: `plugin/skills/implement/SKILL.md` (paso 2)
- Test: `src/domains/develop/__tests__/prompts.test.ts`, que ya lee skills con `readFileSync`

- [ ] **Step 1: Test que falla.**

```ts
describe('the sections the skills write in a PR body (#740)', () => {
  const read = (name: string) => readFileSync(`plugin/skills/${name}/SKILL.md`, 'utf8');

  it('leave what a person may want different under «Para revisar»', () => {
    expect(read('implement')).toContain('«## Para revisar»');
    expect(read('implement')).not.toContain('Decisiones propias');
    expect(read('fix-findings')).toContain('«## Para revisar»');
    expect(read('fix-findings')).toContain('si el PR ya tiene «## Decisiones propias», ahí');
  });

  it('put the questions before «Cómo se verificó»', () => {
    expect(read('fix-findings')).toContain('justo antes de «## Cómo se verificó»');
  });
});
```

- [ ] **Step 2: Correrlo.** `pnpm vitest run src/domains/develop/__tests__/prompts.test.ts` → FAIL.

- [ ] **Step 3: Editar `fix-findings`.**
  - Paso 2, decisiones: se anota bajo «## Para revisar» (`si el PR ya tiene «## Decisiones propias», ahí`) solo lo que una persona podría querer distinto, en una línea. Las demás no se anotan.
  - Paso 6, al actualizar: «## Qué cambió» pasa a «## Qué entrega»; la descripción queda igual de corta: se reescribe lo viejo, sin sumar un historial de la vuelta, rutas ni inventarios.
  - Paso 6, preguntas: `justo antes de «## Cómo se verificó»` (en un PR viejo, antes de «## Fuera de alcance»; con template, como hoy).
- [ ] **Step 4: Editar `implement`,** paso 2: lo que decidió por falta de información va en «## Para revisar».
- [ ] **Step 5: Correr lo mismo** → PASS.
- [ ] **Step 6: Commit:** `Las skills escriben la descripción corta (#740)`

### Task 4: La documentación y la comprobación final

**Files:**
- Modify: `docs/site/src/content/docs/guias/decidir-un-pr.mdx:8-29`, `docs/site/src/content/docs/como-funciona/review.mdx:51`, `docs/site/src/content/docs/empezar/que-es.mdx:22`, `docs/site/src/content/docs/empezar/primer-issue.mdx:25`, `README.md:24`, `docs/DESIGN.md:699,1280`
- Modify: `demo/agent-script.json:14` (la descripción de ejemplo: «## Qué entrega» y «## Cómo se verificó», con «Cómo probar» plegado)
- Modify: `docs/site/src/assets/capturas/pr-descripcion.png`

- [ ] **Step 1: Actualizar los textos** con las secciones y el orden de Global Constraints. En `decidir-un-pr.mdx`, la tabla, el consejo («Para revisar» en lugar de las decisiones propias) y la sección del template; una línea aclara que un pull request anterior conserva sus secciones.
- [ ] **Step 2: Rehacer la captura** con `pnpm demo` y datos inventados. Si no se puede, decirlo en el pull request.
- [ ] **Step 3: Comprobar.** `git grep -n "Decisiones propias\|Qué se pidió"` solo deja compatibilidad con pull requests viejos, sus tests y `docs/superpowers/`.
- [ ] **Step 4: Correr** `pnpm format`, `pnpm lint`, `pnpm typecheck` y `pnpm test` → todo pasa.
- [ ] **Step 5: Commit:** `Docs: la descripción corta del pull request (#740)`
- [ ] **Step 6: Probar la regla con un agente real** en el entorno de prueba, sobre su repositorio de juguete, con template y sin él: la descripción ronda los 1.500 caracteres, sin rutas de archivos, y dice qué no se probó. Los tests solo prueban el texto de la regla, no lo que escribe el agente.
