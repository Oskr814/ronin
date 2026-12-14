import type { Actor } from './common.js';

// The visible signature (docs/INTEGRATIONS.md §5): what ronin writes with an
// account that doesn't tell it from a person (`personal`, #503) says it's
// ronin's, and who asked for it, at its foot. The outbox signs what it sends
// (domains/model/outbox/operations.ts), and so does what ronin writes
// straight through the integrations (signedAs, platform/actions/ronin-writes.ts).

// Who asked, as the person's account in that integration (@ana) or, without
// one linked, their name. Without a person behind it, just ronin.
export function signature(person: { login: string | null; name: string } | null): string {
  if (!person) return '🤖 ronin';

  return `🤖 ronin, a pedido de ${person.login ? `@${person.login}` : person.name}`;
}

const FOOTER_RULE = '\n\n---\n';

// Any signature of ronin's under its rule, wherever it is in the text.
const SIGNED = /\n*---\n🤖 ronin(?:, a pedido de [^\n]*)?(?=\n|$)/g;

// The text with the footer under a rule; already signed with it, as it is.
export function withFooter(text: string, footer: string): string {
  if (text.endsWith(`${FOOTER_RULE}${footer}`)) return text;

  return `${text}${FOOTER_RULE}${footer}`;
}

// The same, for a text that may carry an older signature of ronin's (a PR
// body read back and edited): that one goes, so there's only one, at the foot.
export function withSignature(text: string, footer: string): string {
  return withFooter(withoutSignature(text), footer);
}

// The text without any signature of ronin's.
export function withoutSignature(text: string): string {
  return text.replace(SIGNED, '').trimEnd();
}

// What ronin writes with the connection's account, signed when that
// account doesn't tell it from a person (§5: `personal`, #503), as the
// outbox signs what it sends: for what still goes straight to the
// integration, not through the outbox. `person` is who asked; without one,
// the account's own (the dev, in a personal install).
export function signedAs(actor: Actor, body: string, person?: { login: string | null; name: string } | null): string {
  if (actor.distinctActor) return body;

  const own = actor.identity?.login ?? actor.identity?.id ?? null;

  return withSignature(body, signature(person ?? (own ? { login: own, name: own } : null)));
}
