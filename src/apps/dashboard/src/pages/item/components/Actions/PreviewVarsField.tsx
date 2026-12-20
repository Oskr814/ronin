import { useState } from 'react';
import { changeVars, draftProblem, hasDraft, NO_DRAFT, usePreviewVars, type VarsDraft } from '@apps/dashboard/src/lib/preview-vars.js';
import { VarsEditor } from '@apps/dashboard/src/shell/vars/VarsEditor.js';

// The variables a preview comes up with (#1162), folded in its dialog: most need none.
export function PreviewVarsField({ item, draft, onChange }: { item: string; draft: VarsDraft; onChange: (draft: VarsDraft) => void }) {
  const given = usePreviewVars(item).data?.vars.length ?? 0;

  return (
    <details className="dlg-vars">
      <summary>Variables de entorno{given > 0 ? ` · ${given === 1 ? '1 definida' : `${given} definidas`}` : ''}</summary>
      <VarsEditor item={item} draft={draft} onChange={onChange} disabled={false} />
    </details>
  );
}

// `save`: before the preview is asked for, with the dialog still open, since
// the values aren't kept to come back with. Why it couldn't, or null.
export function useVarsDraft(item: string) {
  const [draft, setDraft] = useState<VarsDraft>(NO_DRAFT);

  const save = async (): Promise<string | null> => {
    if (!hasDraft(draft)) return null;

    const problem = draftProblem(draft);
    if (problem) return problem;

    try {
      await changeVars(item, draft, { restart: false });

      return null;
    } catch (e) {
      return `No se pudieron guardar las variables: ${(e as Error).message}`;
    }
  };

  return { draft, setDraft, save };
}
