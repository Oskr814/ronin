import { describe, expect, it } from 'vitest';
import { textsIn } from '@apps/dashboard/ui-texts.js';
import { disguiser, inventor } from './disguise.js';

const texts = textsIn([
  {
    name: 'a.tsx',
    text: 'import x from "marta";\nexport const A = ({ n, who }) => <p title="Cerrar">Sin responder <b>{`Parte ${n} de ${who}`}</b>{`${n} · ${who}`}</p>;',
  },
]);
const disguise = () =>
  disguiser(
    texts,
    inventor(() => 0.5),
  );

describe('the texts of a screenshot', () => {
  it('stay only when they are written in the code', () => {
    const of = disguise();

    expect(of('  Sin responder ')).toBe('  Sin responder ');
    expect(of('Cerrar')).toBe('Cerrar');
    // Imported from a file, not shown.
    expect(of('marta')).not.toBe('marta');
  });

  it('keep the fixed part of a template, and its data goes', () => {
    const out = disguise()('Parte 2 de Fabrikam');

    expect(out).toMatch(/^Parte \d de \p{Lu}\p{L}+$/u);
    expect(out).not.toContain('Fabrikam');
  });

  it('are replaced when a template says too little to tell', () => {
    expect(disguise()('Litware · Fabrikam')).not.toMatch(/Litware|Fabrikam/);
  });

  it('leave no word, number or address of the data, and the same one is always the same', () => {
    const of = disguise();
    const out = of('Avisó persona@gmail.com: contoso/pagos debe 48.250, PAGOS vence 北京 Ñandú');

    expect(out).not.toMatch(/persona|gmail|contoso|pagos|48|250|北京|ñandú/i);
    expect(of('contoso')).toBe(/: (\p{L}+)\//u.exec(out)![1]);
  });
});
