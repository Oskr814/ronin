// The published versions of ronin (#1357): GitHub's releases of this
// repository, named by their date (v2026.12.24-1), each with its list of
// pull requests as its text (CONTRIBUTING.md, «El título»).

export interface Release {
  version: string;
  publishedAt: string;
  url: string;
  // What it brings, as its pull requests' titles say it.
  news: string[];
  fixes: number;
  // The pull requests that ask for something by hand when updating (`feat!:`).
  byHand: Array<{ title: string; url: string }>;
}

const VERSION = /^v(\d{4})\.(\d{2})\.(\d{2})-(\d+)$/;

export const isVersion = (text: string): boolean => VERSION.test(text);

// By their numbers: -10 comes after -9.
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (VERSION.exec(v) ?? []).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];

  return x.map((n, i) => n - (y[i] ?? 0)).find((d) => d !== 0) ?? 0;
}

const LINE = /^[*-] (.+) by @\S+ in (https:\/\/\S+\/pull\/\d+)\s*$/;
const TITLE = /^(\w+)(?:\([^)]*\))?(!)?:\s+(.+)$/;

const readable = (title: string) => {
  const text = title.replace(/(\s*\(#\d+\))+\s*$/, '');

  return text.charAt(0).toUpperCase() + text.slice(1);
};

function changes(body: string): Pick<Release, 'news' | 'fixes' | 'byHand'> {
  const out: Pick<Release, 'news' | 'fixes' | 'byHand'> = { news: [], fixes: 0, byHand: [] };
  for (const line of body.split('\n')) {
    const [, whole, url] = LINE.exec(line.trim()) ?? [];
    const [, type, bang, text] = TITLE.exec(whole ?? '') ?? [];
    if (!type) continue;

    if (type === 'feat') out.news.push(readable(text));
    if (type === 'fix') out.fixes++;
    if (bang) out.byHand.push({ title: readable(text), url });
  }

  return out;
}

interface GithubRelease {
  tag_name: string;
  html_url: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  body: string | null;
}

// Without a credential: the repository is public, and what an installation
// works with on GitHub has nothing to do with this. The newest first.
const RELEASES = 'https://api.github.com/repos/Oskr814/ronin/releases?per_page=50';

export async function readReleases(fetcher: typeof fetch = fetch): Promise<Release[]> {
  const res = await fetcher(RELEASES, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GitHub respondió ${res.status}`);
  const all = (await res.json()) as GithubRelease[];

  return all
    .filter((r) => !r.draft && !r.prerelease && r.published_at && isVersion(r.tag_name))
    .map((r) => ({ version: r.tag_name, publishedAt: r.published_at!, url: r.html_url, ...changes(r.body ?? '') }))
    .sort((a, b) => compareVersions(b.version, a.version));
}
