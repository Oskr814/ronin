export const PAGE = 25;

export function Pager({ total, pages, page, go }: { total: number; pages: number; page: number; go: (page: number) => void }) {
  const from = (page - 1) * PAGE + 1;
  const to = Math.min(page * PAGE, total);
  // Every number up to 7 pages; past that, the first, the last and the ones around this one.
  const nums = Array.from({ length: pages }, (_, i) => i + 1).filter((n) => pages <= 7 || n === 1 || n === pages || Math.abs(n - page) <= 1);
  return (
    <nav className="pd-pager" aria-label="Páginas">
      <span>
        {from}–{to} de {total}
      </span>
      <span className="pg">
        <button disabled={page === 1} aria-label="Anterior" onClick={() => go(page - 1)}>
          ‹
        </button>
        {nums.map((n, i) => [
          i && n - nums[i - 1] > 1 ? (
            <span key={`g${n}`} className="gap">
              …
            </span>
          ) : null,
          <button key={n} aria-current={n === page ? 'page' : 'false'} onClick={() => go(n)}>
            {n}
          </button>,
        ])}
        <button disabled={page === pages} aria-label="Siguiente" onClick={() => go(page + 1)}>
          ›
        </button>
      </span>
    </nav>
  );
}
