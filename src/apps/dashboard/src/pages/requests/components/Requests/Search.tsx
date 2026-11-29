import { useCommonWords } from '@apps/dashboard/src/shell/hooks.js';

export function Search({ q, change }: { q: string; change: (q: string) => void }) {
  const common = useCommonWords();

  return (
    <label className="search pd-search">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        type="search"
        placeholder={`Buscar un pedido (número, título, persona, issue o ${common.change.one})`}
        aria-label="Buscar un pedido"
        value={q}
        onChange={(e) => {
          change(e.target.value);
        }}
      />
    </label>
  );
}
