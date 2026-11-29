// The request's tabs, each with its count when it has one.
export function Tabs<T extends string>({
  tabs,
  tab,
  counts,
  pick,
}: {
  tabs: Array<[T, string]>;
  tab: T;
  counts: Partial<Record<T, number>>;
  pick: (tab: T) => void;
}) {
  return (
    <div className="doctabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} className="doctab" role="tab" aria-selected={tab === k} onClick={() => pick(k)}>
          {label}
          {counts[k] ? (
            <>
              {' '}
              <span className="c">{counts[k]}</span>
            </>
          ) : null}
        </button>
      ))}
    </div>
  );
}
