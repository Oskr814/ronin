// A spec's draft by its sections (#1086): what the Spec tab shows and what
// ronin's messages link to. Its four sections are always there, the ones
// still missing with what they wait for; the rest of `spec.md` (Decisiones,
// Escenarios…) comes after, as it is.

export const SPEC_FILE = 'spec.md';

export const DRAFT_SECTIONS = ['Lo que se busca', 'Alcance', 'Criterios de aceptación', 'Preguntas abiertas'] as const;

export const UNDEFINED_YET = 'Sin definir todavía: sale de la conversación.';

export interface DraftSection {
  // Its anchor in the tab: `spec-sec-<key>`.
  key: string;
  title: string;
  // Its Markdown; null while ronin hasn't written it.
  body: string | null;
  changed: boolean;
}

// «Criterios de aceptación», «criterios de aceptacion:» and «2. Criterios de aceptación» are one.
export function sectionKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[\d.\s]+/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export const sectionAnchor = (title: string) => `spec-sec-${sectionKey(title)}`;

// The `## ` sections of the file, in order; what comes before the first
// (its `# ` title and a first paragraph) is `intro`.
function split(text: string): { intro: string; sections: Array<{ title: string; body: string }> } {
  const sections: Array<{ title: string; body: string[] }> = [];
  const intro: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    const heading = !fenced && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) sections.push({ title: heading[1]!, body: [] });
    else if (sections.length) sections.at(-1)!.body.push(line);
    else if (!/^#\s/.test(line)) intro.push(line);
  }

  return { intro: intro.join('\n').trim(), sections: sections.map((s) => ({ title: s.title, body: s.body.join('\n').trim() })) };
}

// `changed`: the sections of `spec.md` the last answer changed, as ronin named them.
export function draftOf(text: string | null | undefined, changed: readonly string[] = []): DraftSection[] {
  const { intro, sections } = split(text ?? '');
  const marked = new Set(changed.map(sectionKey));
  const found = new Map(sections.map((s) => [sectionKey(s.title), s]));
  const fixed = DRAFT_SECTIONS.map((title, i): DraftSection => {
    const key = sectionKey(title);
    const own = found.get(key)?.body;
    // A spec written before these sections: its first paragraph says what's sought.
    const body = own || (i === 0 && intro ? intro : null);

    return { key, title, body, changed: marked.has(key) };
  });
  const fixedKeys = new Set(fixed.map((s) => s.key));
  const rest = sections
    .filter((s) => !fixedKeys.has(sectionKey(s.title)))
    .map((s): DraftSection => ({ key: sectionKey(s.title), title: s.title, body: s.body || null, changed: marked.has(sectionKey(s.title)) }));

  return [...fixed, ...rest];
}

// What a message of ronin's changed in `spec.md`: the sections it names.
export function changedSections(changed: ReadonlyArray<{ file: string; section?: string | null }>): string[] {
  return changed.flatMap((c) => (c.file === SPEC_FILE && c.section ? [c.section] : []));
}

export const DESIGN_FILE = 'design.md';

// The title of an issue's slices, under its draft.
export const SLICES_SECTION = 'Partes';

// The draft's sections a message can link to: its four, and its slices once approved
// («Slices», a spec.md's own section from before they were «Partes»).
const LINKED = [...DRAFT_SECTIONS, SLICES_SECTION, 'Slices'];

export type ChangeChip = { kind: 'section'; title: string } | { kind: 'design' };

// What «Cambió en el spec» lists under a message (#959): only the draft's
// sections, once each and in the draft's order, and one «Diseño» for
// whatever changed in design.md. The rest (Decisiones, a prototype's
// files) is in Archivos.
export function changeChips(changed: ReadonlyArray<{ file: string; section?: string | null }>): ChangeChip[] {
  const named = new Set(changedSections(changed).map(sectionKey));
  const sections = LINKED.filter((title) => named.has(sectionKey(title))).map((title): ChangeChip => ({ kind: 'section', title }));
  const design = changed.some((c) => c.file === DESIGN_FILE);

  return [...sections, ...(design ? [{ kind: 'design' } as const] : [])];
}
