// A long file name cut in the middle (#960): what doesn't fit goes from its
// head, and its end stays, with the extension (`list-co…agination.js`).
// The whole path is the title of what holds it.

const KEEP = 12;
const SHORT = 18;

export function splitMid(name: string): [string, string] {
  if (name.length <= SHORT) return ['', name];

  return [name.slice(0, -KEEP), name.slice(-KEEP)];
}

export function MidName({ name, className = 'nm' }: { name: string; className?: string }) {
  const [head, tail] = splitMid(name);

  return (
    <span className={`${className} mid`}>
      {head && <span className="h">{head}</span>}
      <span className="t">{tail}</span>
    </span>
  );
}
