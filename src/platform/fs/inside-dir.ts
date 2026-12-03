// A path the agent reports must stay inside the run's own output dir: it is
// later read and published, so "../../.env" must never get through.
export function insideDir(path: unknown, outDir: string): string | undefined {
  if (typeof path !== 'string' || path.length === 0) return undefined;
  const absolute = path.startsWith('/') ? path : `${outDir}/${path}`;
  const normalized = absolute.split('/').reduce<string[]>((acc, part) => {
    if (part === '..') acc.pop();
    else if (part !== '.' && part !== '') acc.push(part);
    return acc;
  }, []);
  const result = `/${normalized.join('/')}`;
  return result.startsWith(`${outDir.replace(/\/$/, '')}/`) ? result : undefined;
}
