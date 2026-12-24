import { describe, expect, it } from 'vitest';
import { specCitation } from './spec-refs.js';

// The citations of a spec a part doesn't carry (#1355).
describe('specCitation', () => {
  it.each([
    ['El cupón vencido no se aplica (R1, R2)', 'R1'],
    ['Cumple r y R12.', 'R12'],
    ['El total no cambia, según la decisión 10', 'decisión 10'],
    ['Como piden los requisitos 3 y 4', 'requisitos 3'],
    ['Lo de la sección Alcance del spec', 'sección Alcance del spec'],
    ['El redondeo, según el spec', 'según el spec'],
  ])('finds the one in «%s»', (text, cited) => {
    expect(specCitation(text)).toBe(cited);
  });

  it.each([
    'Cuando el cupón venció, el total no cambia y se avisa por qué.',
    'Usa la fecha de vencimiento que guarda la parte 1.',
    'Sube la imagen a `R2`.',
    '```\nconst R1 = 220;\n```',
    'El modelo R2-D2 y la versión OR10',
    'La decisión de la persona se guarda con su fecha.',
  ])('lets through «%s»', (text) => {
    expect(specCitation(text)).toBeNull();
  });
});
