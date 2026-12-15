import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { Combobox, type ComboOption } from '@ui/components/Combobox.js';
import { repoShort } from '@apps/dashboard/src/shell/state.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// The branch Delegar a ronin starts from (#1040): the repo's main one, or
// any other the repository has, found by its name or its pull request's
// (its work's key, its number, its title). A branch with an open pull
// request shows it; what matters is that the branch exists.

export interface PickedBase {
  // As written; the main branch's name until another is picked.
  name: string;
  root: string;
  // The repository has it.
  valid: boolean;
}

type Branch = { name: string; change: { number: number; title: string; key: string | null } | null };

const detailOf = (b: Branch, root: string) =>
  b.name === root
    ? 'La rama principal'
    : b.change
      ? `${b.change.key ? `${b.change.key} · ` : ''}#${b.change.number} ${b.change.title}`
      : 'Sin pull request abierto';

export function BaseBranchPick({ item, repo, onPick }: { item: string; repo: string; onPick: (base: PickedBase) => void }) {
  const { data, error } = useQuery({
    queryKey: ['branches', item, repo],
    // The answer's type is lost in the route's refusals: it's the one repoBranches gives.
    queryFn: async () => (await ok(client.api.items[':id'].branches.$get({ param: itemParam(item), query: { repo } }))) as { root: string; branches: Branch[] },
    staleTime: 60_000,
  });
  const root = data?.root ?? '';
  // What's written, the main branch's name until it's touched; left empty, the main branch.
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? root;
  const name = shown.trim() || root;
  const chosen = data?.branches.find((b) => b.name === name);

  // Without the list, only the main branch: as if nothing was picked.
  const valid = Boolean(chosen) || (Boolean(error) && text === null);

  useEffect(() => onPick({ name, root, valid }), [name, root, valid, onPick]);

  const options: ComboOption[] = (data?.branches ?? []).map((b) => ({
    value: b.name,
    detail: detailOf(b, root),
    ...(b.change ? { keywords: `${b.change.key ?? ''} #${b.change.number} ${b.change.title}` } : {}),
  }));
  const line = error
    ? `No se pudieron leer las ramas: ${(error as Error).message}`
    : !data
      ? 'Leyendo las ramas…'
      : chosen
        ? detailOf(chosen, root)
        : `No hay ninguna rama ${name} en ${repoShort(repo)}.`;

  return (
    <>
      <label className="field">
        <span>Rama base</span>
        <Combobox id="dlg-base" options={options} value={shown} onChange={setText} empty="Ninguna rama coincide." />
      </label>
      <p className="m base-line" id="dlg-base-line">
        {line}
      </p>
    </>
  );
}
