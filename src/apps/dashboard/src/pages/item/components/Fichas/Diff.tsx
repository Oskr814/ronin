// The finding's draft change of the after, as a unified diff, and what it adds up to.
export function Diff({ patch }: { patch: string }) {
  return (
    <pre className="diff">
      {patch.split('\n').map((l, i) => (
        <span key={i} className={l.startsWith('diff --git') ? 'f' : l.startsWith('@@') ? 'h' : /^\+(?!\+\+)/.test(l) ? 'a' : /^-(?!--)/.test(l) ? 'd' : ''}>
          {l || ' '}
        </span>
      ))}
    </pre>
  );
}
export function diffStat(patch: string) {
  const lines = patch.split('\n');
  const files = lines.filter((l) => l.startsWith('diff --git')).length;
  return `+${lines.filter((l) => /^\+(?!\+\+)/.test(l)).length} −${lines.filter((l) => /^-(?!--)/.test(l)).length}${files ? ` · ${files} ${files === 1 ? 'archivo' : 'archivos'}` : ''}`;
}
