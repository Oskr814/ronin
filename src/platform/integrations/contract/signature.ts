// ronin used to sign what it wrote with a person's own account: «🤖 ronin, a
// pedido de @ana» at its foot, under a rule. It doesn't name itself in a repo
// anymore (#1347, #1394); what was written before may still carry it.
const SIGNED = /\n*---\n🤖 ronin(?:, a pedido de [^\n]*)?(?=\n|$)/g;

// The text without any signature of ronin's, wherever it is.
export function withoutSignature(text: string): string {
  return text.replace(SIGNED, '').trimEnd();
}
