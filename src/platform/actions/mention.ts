import { withoutSignature } from '../integrations/contract/signature.js';

// "@persona" pings that person on GitHub; an e-mail address ("x@y.z"), an
// npm scope ("@scope/pkg") and anything inside backticks don't. Same rule
// every prompt repeats, enforced. ronin's own signature isn't the agent's
// (#503: "a pedido de @dev", in a PR body it reads back and writes again):
// whoever writes it signs it again, once.
const MENTION_RE = /(^|[^\w.+-])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![A-Za-z0-9/-])/;
const EVERY_MENTION_RE = new RegExp(MENTION_RE.source, 'g');
const CODE_RE = /```[\s\S]*?```|`[^`\n]*`/g;

export function hasMention(text: string): boolean {
  return MENTION_RE.test(withoutSignature(text).replace(CODE_RE, ''));
}

// Whom a text mentions, each account once.
export function mentionsIn(text: string): string[] {
  const found = [...withoutSignature(text).replace(CODE_RE, '').matchAll(EVERY_MENTION_RE)].map((m) => m[2]!);

  return [...new Map(found.map((login) => [login.toLowerCase(), login])).values()];
}
