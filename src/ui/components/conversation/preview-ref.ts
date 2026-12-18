// A message written from the preview (#1084), as its chip says it: the
// element pointed at, or the app's page. The dashboard's chat and the
// preview's own show it the same.

export interface PreviewRefShown {
  kind: 'preview';
  page: string;
  element?: { label: string; component?: string; file?: string };
}

// «‹button› «Guardar» · Boton.tsx», or «Preview · /pedidos».
export function previewLabel(r: PreviewRefShown): string {
  if (!r.element) return `Preview · ${r.page}`;

  return r.element.label;
}

// On hover: the page, and where the element comes from.
export function previewTitle(r: PreviewRefShown): string {
  const from = [r.element?.component, r.element?.file].filter(Boolean).join(' · ');

  return [`En la preview, ${r.page}`, from].filter(Boolean).join('\n');
}
