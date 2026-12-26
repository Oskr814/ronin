import { log } from '@platform/logger.js';
import { RONIN_REPO } from './template.js';
import type { SimilarIssue } from './types.js';

// Whether someone already reported it: ronin's issues that share words with
// what the person wrote. GitHub finds those with any of them, and here only
// the ones that share enough stay.

const API = 'https://api.github.com';
const SHOWN = 3;
// GitHub takes five operators in a search.
const MAX_TERMS = 6;

const COMMON = new Set(
  (
    'algo algún alguna antes aparece aquí aunque cada como cómo cuando cuándo debería debe desde después dice donde dónde ella ellos entonces entre error errores ' +
    'esperaba esta está estaba estaban están este esto estos falla fallo hace hacer hacia hasta hago luego mientras mismo mucho muestra nada para pero poder podía ' +
    'porque puede puedo queda quiero ronin sale segundo sigue siempre sobre solo sólo también tampoco tengo tiene toda todas todavía todo todos unos usar veces vista ' +
    'about after before doesn does from have shows that then there this when with would'
  ).split(' '),
);

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// The words that say what it's about, the longest first; never the name of
// a repository of the installation, which would leave for GitHub.
export function termsOf(text: string, repos: string[]): string[] {
  const names = new Set(repos.flatMap((repo) => plain(repo).split(/[^\p{L}\p{N}]+/u)));
  const words = text
    // An address, an email or a path says whose it is, not what fails.
    .replace(/\S*[@/\\]\S*/g, ' ')
    .toLowerCase()
    .match(/\p{L}{4,}/gu);
  const unique = [...new Set(words ?? [])].filter((w) => !COMMON.has(w) && !names.has(plain(w)));

  return unique.sort((a, b) => b.length - a.length).slice(0, MAX_TERMS);
}

interface FoundIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: 'open' | 'closed';
  created_at: string;
  closed_at: string | null;
}

// How many of the words it has, by their start: «conversación» also finds «conversaciones».
const sharing = (text: string, terms: string[]) => {
  const said = plain(text);

  return terms.filter((term) => said.includes(plain(term).slice(0, Math.max(4, term.length - 2)))).length;
};

// A spec has every word somewhere: only a short body says as much as a title.
const SHORT_BODY = 3000;

export function closest(found: FoundIssue[], terms: string[]): SimilarIssue[] {
  const enough = Math.min(2, terms.length);

  return (
    found
      .map((issue) => {
        const title = sharing(issue.title, terms);
        const body = issue.body ?? '';
        const whole = body.length <= SHORT_BODY ? sharing(`${issue.title}\n${body}`, terms) : title;

        return { issue, title, score: title * 2 + whole };
      })
      .filter((f) => f.title >= enough || (f.title > 0 && f.score - f.title * 2 > enough))
      .sort((a, b) => b.score - a.score)
      // Far from the closest one, it only shares common words.
      .filter((f, _i, [first]) => f.score >= first!.score * 0.6)
      .slice(0, SHOWN)
      .map(({ issue }) => ({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        open: issue.state === 'open',
        at: issue.closed_at ?? issue.created_at,
      }))
  );
}

// Null when GitHub didn't answer: the person is told it couldn't be checked.
export async function similarIssues(text: string, repos: string[], token: string | null, fetcher: typeof fetch = fetch): Promise<SimilarIssue[] | null> {
  const terms = termsOf(text, repos);
  if (!terms.length) return [];

  const q = `repo:${RONIN_REPO} is:issue (${terms.join(' OR ')})`;
  const ask = (auth: string | null) =>
    fetcher(`${API}/search/issues?q=${encodeURIComponent(q)}&per_page=30`, {
      headers: { accept: 'application/vnd.github+json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
  try {
    let res = await ask(token);
    // A token that can't read there: the repository is public, without one it can.
    if (token && [401, 403, 404, 422].includes(res.status)) res = await ask(null);
    if (!res.ok) throw new Error(`GitHub respondió ${res.status}`);

    return closest(((await res.json()) as { items: FoundIssue[] }).items, terms);
  } catch (error) {
    log.info(`reporte de un error: no se pudieron buscar issues parecidos: ${(error as Error).message}`);

    return null;
  }
}
