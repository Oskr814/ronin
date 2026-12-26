import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { Combobox, type ComboOption } from '@ui/components/Combobox.js';
import { repoShort } from '@apps/dashboard/src/shell/state.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { Said } from '@apps/dashboard/src/lib/words.js';

// The branch Delegar a ronin starts from (#1040): the repo's main one, there
// at once, or any other the repository has, only by searching it: by its name
// or its pull request's (its work's key, its number, its title). A branch with an open pull
// request shows it; what matters is that the branch exists.

export interface PickedBase {
  // As written; the main branch's name until another is picked.
  name: string;
  root: string;
  // The repository has it.
  valid: boolean;
}

type Branch = { name: string; change: { number: number; title: string; key: string | null } | null };

// In the integration's words: «#212» and «Sin pull request abierto» on GitHub, «!212» and «Sin merge request abierto» on GitLab.
const detailOf = (b: Branch, root: string, words: Said) =>
  b.name === root
    ? 'La rama principal'
    : b.change
      ? `${b.change.key ? `${b.change.key} · ` : ''}${words.ref(b.change.number)} ${b.change.title}`
      : `Sin ${words.one} ${words.a.startsWith('una ') ? 'abierta' : 'abierto'}`;

// Not a search per key.
const TYPING_MS = 250;

// The answer's type is lost in the route's refusals: it's the one repoBranches gives.
const readBranches = async (item: string, repo: string, q?: string) =>
  (await ok(client.api.items[':id'].branches.$get({ param: itemParam(item), query: { repo, ...(q ? { q } : {}) } }))) as { root: string; branches: Branch[] };

export function BaseBranchPick({ item, repo, onPick }: { item: string; repo: string; onPick: (base: PickedBase) => void }) {
  const words = useWords()(repo).change;
  const main = useQuery({ queryKey: ['branches', item, repo], queryFn: () => readBranches(item, repo), staleTime: 60_000 });
  // What's written, the main branch's name until it's touched; left empty, the main branch.
  const [text, setText] = useState<string | null>(null);
  const typed = text?.trim() ?? '';
  const asked = useSettled(typed, TYPING_MS);
  const search = useQuery({
    queryKey: ['branches', item, repo, asked],
    queryFn: () => readBranches(item, repo, asked),
    enabled: Boolean(asked),
    staleTime: 60_000,
    // The ones found stay while the next are read; never another repository's.
    placeholderData: (before, query) => (query?.queryKey[2] === repo ? before : undefined),
  });
  const root = main.data?.root ?? '';
  const name = typed || root;

  // The one picked stays picked while its own name is searched.
  const [picked, setPicked] = useState<{ repo: string; branch: Branch } | null>(null);
  const found = (search.data?.branches ?? []).filter((b) => b.name !== root);
  const branches: Branch[] = [...(root ? [{ name: root, change: null }] : []), ...found];
  const chosen = branches.find((b) => b.name === name) ?? (picked?.repo === repo && picked.branch.name === name ? picked.branch : undefined);
  const searching = Boolean(typed) && (asked !== typed || search.isFetching);

  // Without the main one's name, as if nothing was picked.
  const valid = Boolean(chosen) || (Boolean(main.error) && !typed);

  useEffect(() => onPick({ name, root, valid }), [name, root, valid, onPick]);

  const write = (value: string) => {
    const branch = branches.find((b) => b.name === value);
    setText(value);
    setPicked(branch ? { repo, branch } : null);
  };
  const options: ComboOption[] = branches.map((b) => ({
    value: b.name,
    detail: detailOf(b, root, words),
    ...(b.change ? { keywords: `${b.change.key ?? ''} #${b.change.number} ${b.change.title}` } : {}),
  }));
  const error = typed ? search.error : main.error;
  const line = chosen
    ? detailOf(chosen, root, words)
    : searching
      ? 'Buscando…'
      : error
        ? `No se pudieron leer las ramas: ${error.message}`
        : !typed
          ? 'Leyendo la rama principal…'
          : `No hay ninguna rama ${name} en ${repoShort(repo)}.`;

  return (
    <>
      <label className="field">
        <span>Rama base</span>
        <Combobox
          id="dlg-base"
          options={options}
          value={text ?? root}
          onChange={write}
          empty={searching ? 'Buscando…' : 'Ninguna rama coincide.'}
          hint="Escribe para buscar otra rama."
        />
      </label>
      <p className="m base-line" id="dlg-base-line">
        {line}
      </p>
    </>
  );
}

// The value once it stops changing for a while.
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);

    return () => clearTimeout(timer);
  }, [value, ms]);

  return settled;
}
