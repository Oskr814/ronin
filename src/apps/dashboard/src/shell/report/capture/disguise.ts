// What a screenshot says, with every text that isn't in ronin's code
// replaced by an invented one of a similar length. It starts from what may
// stay, not from what looks private: a text nobody thought of is replaced.

export interface Texts {
  literals: string[];
  templates: string[][];
}

// By their length: from one letter to twelve or more.
const WORDS = [
  'a y o',
  'de la el un en',
  'sol mar pan luz red',
  'mesa nube lago faro tren',
  'verde papel jarra playa cielo',
  'camino jardín puente lámina cuadro',
  'ventana naranja cometas ladrillo',
  'montañas planetas canastos caracola',
  'escaleras mariposas cuadernos acuarelas',
  'biblioteca calendario carpintero manzanilla',
  'herramienta murciélagos girasoles constelación',
].map((line) => line.split(' '));

// The same word is always the same one within a screenshot, so the page
// still makes sense; the digits, any.
export function inventor(random: () => number = Math.random): (text: string) => string {
  const said = new Map<string, string>();
  const used = WORDS.map(() => 0);
  const invented = (key: string): string => {
    const had = said.get(key);
    if (had) return had;

    const size = Math.min(WORDS.length, [...key].length) - 1;
    const word = /\p{N}/u.test(key) ? [...key].map(() => 1 + Math.floor(random() * 9)).join('') : WORDS[size]![used[size]!++ % WORDS[size]!.length]!;
    said.set(key, word);

    return word;
  };

  return (text) =>
    text.replace(/[\p{L}\p{M}]+|\p{N}+/gu, (word) => {
      const lower = word.toLowerCase();
      const out = invented(lower);
      if (word.length > 1 && word === word.toUpperCase()) return out.toUpperCase();

      return word === lower ? out : out[0]!.toUpperCase() + out.slice(1);
    });
}

// The parts of `text` that a template leaves for data, between its pieces; null when it isn't of that template.
function gaps(text: string, pieces: string[]): string[] | null {
  const [head, ...rest] = pieces;
  const tail = rest.pop();
  if (tail === undefined || !text.startsWith(head!) || !text.endsWith(tail) || text.length < head!.length + tail.length) return null;

  const end = text.length - tail.length;
  const out: string[] = [];
  let at = head!.length;
  for (const piece of rest) {
    const next = piece ? text.indexOf(piece, at) : at;
    if (next < 0 || next + piece.length > end) return null;
    out.push(text.slice(at, next));
    at = next + piece.length;
  }

  return [...out, text.slice(at, end)];
}

export function disguiser({ literals, templates }: Texts, invent = inventor()): (text: string) => string {
  const known = new Set(literals);
  // The one with the most fixed text first.
  const fixed = [...templates].sort((a, b) => b.join('').length - a.join('').length);
  const done = new Map<string, string>();

  const replace = (text: string): string => {
    if (known.has(text)) return text;
    for (const pieces of fixed) {
      const found = gaps(text, pieces);
      if (found) return pieces.map((piece, i) => piece + (i < found.length ? (known.has(found[i]!.trim()) ? found[i] : invent(found[i]!)) : '')).join('');
    }

    return invent(text);
  };

  return (raw) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return raw;
    if (!done.has(text)) done.set(text, replace(text));

    return `${/^\s*/.exec(raw)![0]}${done.get(text)}${/\s*$/.exec(raw)![0]}`;
  };
}
