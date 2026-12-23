import type { ChangeText } from '@platform/integrations/contract/code-content.js';
import { GITHUB_KEY } from '../keys.js';

// Which issue a pull request is of (#1292), by what it says of itself: the
// issue's key in its branch, in any part of it, or in a line that says what
// it closes («Closes PROJ-12»). Anywhere else, the key is only a mention.

export type Why = 'branch' | 'closes' | 'mention';

export interface Claim<K extends string = string> {
  key: K;
  branch: boolean;
  closes: boolean;
}

// Its branch or its closing line names the issue: it's of it, unless it's of several.
export const strong = (claim: Claim) => claim.branch || claim.closes;
export const whyOf = (claim: Claim): Why => (claim.branch ? 'branch' : claim.closes ? 'closes' : 'mention');

export interface KeyMatcher<K extends string = string> {
  key: K;
  inBranch: RegExp;
  inText: RegExp;
  // The host's own word for what it closes (ChangeText.closes), of an issue numbered in it.
  closes: string | null;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `repo`: the pull requests', where «#12» is its own issue 12.
export function matcherOf<K extends string>(key: K, repo: string): KeyMatcher<K> {
  const github = GITHUB_KEY.exec(key);
  if (!github) {
    const found = new RegExp(`(?<![a-z0-9])${escaped(key)}(?!\\d)`, 'i');
    return { key, inBranch: found, inText: found, closes: null };
  }

  const [, own, number] = github;
  const short = own!.toLowerCase() === repo.toLowerCase() ? `|(?<![\\w/.-])#${number}(?!\\d)` : '';

  return {
    key,
    // A bare number in a branch says nothing: only «issue-12», as ronin's own are named.
    inBranch: short ? new RegExp(`(?<![a-z0-9])(?:issue|gh)[-_/]?${number}(?!\\d)`, 'i') : /(?!)/,
    inText: new RegExp(`(?<![\\w.-])${escaped(own!)}(?:#|/issues/)${number}(?!\\d)${short}`, 'i'),
    closes: key.toLowerCase(),
  };
}

const CLOSING = /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|cierra|resuelve|corrige|arregla)(?![\w-])\s*:?/gi;
const NOT = /(?:\b(?:no|not|never|nunca|sin)|n['’]t)\s+$/i;
const REF = /#\d+|\/issues\/\d+|[a-z]\w*-\d+/i;
const JOINS = /^(?:and|y|e|&|the|el|la|los|las|issues?|tickets?|\*\*|:|-)$/i;

// What the text says it closes: the references that follow the verb, one
// after another. «Closes PROJ-12 and PROJ-13», but not «fixes the test of PROJ-12».
export function closingRefs(body: string): string {
  const text = body.replace(/<!--[\s\S]*?-->/g, '').replace(/```[\s\S]*?```/g, '');
  const refs: string[] = [];
  for (const line of text.split('\n')) {
    for (const verb of line.matchAll(CLOSING)) {
      if (NOT.test(line.slice(0, verb.index))) continue;

      for (const word of line
        .slice(verb.index + verb[0].length)
        .split(/[\s,]+/)
        .filter(Boolean)) {
        if (REF.test(word)) refs.push(word);
        else if (!JOINS.test(word)) break;
      }
    }
  }

  return refs.join('\n');
}

export function claimsOf<K extends string>(change: Pick<ChangeText, 'title' | 'body' | 'branch' | 'closes'>, matchers: Array<KeyMatcher<K>>): Array<Claim<K>> {
  const closing = closingRefs(change.body);
  const host = new Set(change.closes.map((c) => c.toLowerCase()));
  const said = `${change.title}\n${change.body}`;

  return matchers.flatMap((m) => {
    const branch = m.inBranch.test(change.branch);
    const closes = (m.closes !== null && host.has(m.closes)) || m.inText.test(closing);

    return branch || closes || m.inText.test(said) ? [{ key: m.key, branch, closes }] : [];
  });
}

// The issue it's of: the only one its branch or its closing line names. Of
// several, the only one its branch does, or else the only one it closes.
// 'several' when neither tells, null when it names none.
export function ownerOf<K extends string>(claims: Array<Claim<K>>): { key: K } | 'several' | null {
  const named = claims.filter(strong);
  if (!named.length) return null;

  const branch = named.filter((c) => c.branch);
  const closes = named.filter((c) => c.closes);
  const only = [named, branch, closes].find((of) => of.length === 1);

  return only ? { key: only[0]!.key } : 'several';
}
