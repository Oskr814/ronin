import { z } from 'zod';

// What a part says without its spec at hand (#1355): its title and its
// detail go to its issue, and whoever reads it there may not have the spec.
// A citation of it («R1», «decisión 10», «según el spec») is refused; what
// it says is written instead. Code between backticks isn't looked at: there
// R2 may be something of the product's.

const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
const CITATIONS = [
  /(?<![\p{L}\p{N}_-])R\d{1,3}(?![\p{L}\p{N}_-])/u,
  /(?<!\p{L})(?:requisitos?|decisi[oó]n(?:es)?)\s+(?:n\.?\s?º\s*|#)?\d+/iu,
  /(?<!\p{L})(?:secci[oó]n|criterio|punto)\s+[^\s.,;]+\s+del\s+(?:spec|dise[nñ]o)(?!\p{L})/iu,
  /(?<!\p{L})(?:seg[uú]n|ver|v[eé]ase|como\s+(?:dice|pide|define))\s+(?:en\s+)?el\s+spec(?!\p{L})/iu,
];

// The first citation of the spec in a text, as it's written; null without one.
export function specCitation(text: string): string | null {
  const said = text.replace(CODE, ' ');
  for (const citation of CITATIONS) {
    const found = citation.exec(said);
    if (found) return found[0];
  }

  return null;
}

// For the text of a part, in a plan or in a change to one.
export const withoutCitations = <T extends z.ZodType<string>>(schema: T) =>
  schema.superRefine((text, ctx) => {
    const cited = specCitation(text);
    if (cited)
      ctx.addIssue({
        code: 'custom',
        message: `cita el spec («${cited}»), y quien lee la parte no lo tiene: escribe ahí lo que dice, con sus reglas y sus casos límite. Los requisitos que cubre van en "covers". Si no es una cita, escríbelo entre comillas invertidas`,
      });
  });

// The requirements of the spec a part covers: only kept in ronin, never in its issue.
export const covers = z
  .array(z.string().regex(/^R\d{1,3}$/, 'cada requisito va como en el spec: "R1"'))
  .max(50)
  .describe('Los requisitos del spec que cubre, como ["R1","R2"]: un dato que se ve en ronin y no se escribe en el issue');
