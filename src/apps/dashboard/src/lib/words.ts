import type { Term, Vocabulary } from '@platform/integrations/registry/vocabulary.js';

// What the dashboard says of a change or an issue of a repo, in its
// integration's words (#611): «el pull request #12» on GitHub, «el merge
// request !12» on GitLab. Never written by hand: test/tone finds a «pull
// request» in the dashboard's text.

export interface Said {
  // «pull request», «pull requests».
  one: string;
  many: string;
  // «el pull request», «la incidencia».
  the: string;
  // «un pull request», «una incidencia».
  a: string;
  // «del pull request», «de la incidencia».
  of: string;
  // «al pull request», «a la incidencia».
  to: string;
  // «#12», «!12», «ENG-12».
  ref: (number: number | string) => string;
}

export interface Words {
  change: Said;
  issue: Said;
}

function said(term: Term): Said {
  const male = term.article === 'el';
  return {
    one: term.one,
    many: term.many,
    the: `${term.article} ${term.one}`,
    a: `${male ? 'un' : 'una'} ${term.one}`,
    of: male ? `del ${term.one}` : `de la ${term.one}`,
    to: male ? `al ${term.one}` : `a la ${term.one}`,
    // A number is an issue numbered by repo (#26); a key says it all (ENG-12).
    ref: (number) => `${typeof number === 'number' ? (term.numbered ?? term.prefix) : term.prefix}${number}`,
  };
}

// GitHub's, for a repo the snapshot hasn't named yet.
const GITHUB: Vocabulary = {
  // tone: keep, the integration's word, written once here.
  change: { one: 'pull request', many: 'pull requests', article: 'el', prefix: '#' },
  issue: { one: 'issue', many: 'issues', article: 'el', prefix: '#' },
};

// Where there's no integration to ask: the model's words.
const NEUTRAL: Vocabulary = {
  change: { one: 'cambio', many: 'cambios', article: 'el', prefix: '#' },
  issue: { one: 'issue', many: 'issues', article: 'el', prefix: '#' },
};

export function wordsOf(vocabulary: Vocabulary | undefined): Words {
  const v = vocabulary ?? GITHUB;
  return { change: said(v.change), issue: said(v.issue) };
}

// The words of a page about several repos (Hoy, Métricas): theirs when they
// all say the same, the model's («cambio») when they don't.
export function commonWords(vocabularies: Array<Vocabulary | undefined>): Words {
  const all = vocabularies.map((v) => v ?? GITHUB);
  const same = (pick: (v: Vocabulary) => string) => all.every((v) => pick(v) === pick(all[0]));
  if (!all.length) return wordsOf(GITHUB);
  return {
    change: said(same((v) => v.change.one) ? all[0].change : NEUTRAL.change),
    issue: said(same((v) => v.issue.one) ? all[0].issue : NEUTRAL.issue),
  };
}

// A sentence's first letter, capitalized: «El pull request #12».
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
