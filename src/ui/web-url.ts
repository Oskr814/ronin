// An address that came from outside (a check's, written by whoever publishes
// it), only if it's a web one: a link never opens a javascript: or a file:.
export function webUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;

  try {
    return ['http:', 'https:'].includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}
