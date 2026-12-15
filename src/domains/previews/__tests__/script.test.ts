import { describe, expect, it } from 'vitest';
import { dataPlan, dataScriptOf, seedIsEnough, validScriptCommand } from '../preview/script.js';

const body = (sql: string) =>
  [
    '## Cómo se verificó',
    '',
    'Los tests de la lista.',
    '',
    '<details><summary>Cómo probar</summary>',
    '',
    '**Datos:**',
    '- Un cliente con 15 catálogos, 3 vencidos',
    '- La bandera de catálogos encendida',
    '',
    '**Pasos:**',
    '1. Como vendedor, abrir /catalogos.',
    '',
    '**Script de datos:**',
    '',
    '```sql',
    sql,
    '```',
    '</details>',
    '',
    '## Decisiones propias',
  ].join('\n');

const SQL = '-- servicio: postgres_ecommerce\n-- comando: psql -v ON_ERROR_STOP=1 -U root -d tienda\nBEGIN;\nINSERT INTO t SELECT 1;\nCOMMIT;';

describe('dataScriptOf', () => {
  it('takes the script of «Cómo probar», where it runs and the data it leaves', () => {
    // Arrange
    const description = body(SQL);

    // Act
    const script = dataScriptOf(description);

    // Assert
    expect(script).toEqual({
      service: 'postgres_ecommerce',
      command: 'psql -v ON_ERROR_STOP=1 -U root -d tienda',
      sql: `${SQL}\n`,
      data: ['Un cliente con 15 catálogos, 3 vencidos', 'La bandera de catálogos encendida'],
    });
  });

  it('has none without the block, without where it runs, or outside «Cómo probar»', () => {
    // Arrange
    const outside = `\`\`\`sql\n${SQL}\n\`\`\`\n\n<details><summary>Cómo probar</summary>\n\n**Datos:**\n- Los del seed base.\n</details>`;

    // Act
    const found = [dataScriptOf('## Qué cambió\n\nNada.'), dataScriptOf(body('BEGIN; COMMIT;')), dataScriptOf(outside)];

    // Assert
    expect(found).toEqual([null, null, null]);
  });

  // It comes from a PR's description and runs in the app's container: an SQL client, no shell.
  it('refuses a command that is not a plain SQL client', () => {
    // Arrange
    const shell = SQL.replace('psql -v', 'psql; curl evil -v');

    // Act
    const script = dataScriptOf(body(shell));

    // Assert
    expect(script).toBeNull();
    expect(validScriptCommand('mysql -u root tienda')).toBe(true);
    expect(validScriptCommand('psql -U $USER')).toBe(false);
    expect(validScriptCommand('sh -c psql')).toBe(false);
    expect(validScriptCommand('psql -c "drop table x"')).toBe(false);
  });
});

const steps = (datos: string[]) =>
  ['Arregla el filtro.', '', '<details><summary>Cómo probar</summary>', '', ...datos, '', '**Pasos:**', '1. Abrir /pedidos.', '</details>'].join('\n');

describe('seedIsEnough', () => {
  it.each([
    ['the words ronin writes', ['**Datos:**', 'Los del seed base.']],
    ['them in a list', ['**Datos:**', '- Los del seed base']],
    ['other words for it', ['**Datos:**', '- Solo los usuarios del seed.']],
    ['nothing needed', ['**Datos:**', 'No hacen falta.']],
    ['no «Datos» at all', []],
  ])('is true for %s', (_case, datos) => {
    // Arrange
    const body = steps(datos);

    // Act
    const enough = seedIsEnough(body);

    // Assert
    expect(enough).toBe(true);
  });

  it.each([
    ['records it asks for', ['**Datos:**', '- Un cliente con 15 catálogos, 3 vencidos']],
    ['the seed and something more', ['**Datos:**', '- Los del seed base', '- Un pedido vencido']],
    ['the seed and more in one line', ['**Datos:**', 'Los del seed base y un pedido vencido.']],
  ])('is false for %s', (_case, datos) => {
    // Arrange
    const body = steps(datos);

    // Act
    const enough = seedIsEnough(body);

    // Assert
    expect(enough).toBe(false);
  });

  it('is false without «Cómo probar»: the agent deduces it from the diff', () => {
    // Arrange
    const body = 'Arregla el filtro de pedidos.';

    // Act
    const enough = seedIsEnough(body);

    // Assert
    expect(enough).toBe(false);
  });
});

describe('dataPlan', () => {
  const seedOnly = steps(['**Datos:**', 'Los del seed base.']);

  it('needs nothing when the base seed is enough and nobody asked for more', () => {
    // Act
    const plan = dataPlan(seedOnly);

    // Assert
    expect(plan).toEqual({ kind: 'seed' });
  });

  it('runs the agent for what was asked after /preview', () => {
    // Act
    const plan = dataPlan(seedOnly, { instruction: 'un pedido vencido' });

    // Assert
    expect(plan).toEqual({ kind: 'agent' });
  });

  it('runs the agent when it is set to always', () => {
    // Act
    const plan = dataPlan(seedOnly, { always: true });

    // Assert
    expect(plan).toEqual({ kind: 'agent' });
  });

  it('runs the PR’s script when it has one, even set to always', () => {
    // Act
    const plan = dataPlan(body(SQL), { always: true });

    // Assert
    expect(plan).toMatchObject({ kind: 'script', script: { service: 'postgres_ecommerce' } });
  });

  it('runs the agent when «Datos» asks for records without a script', () => {
    // Act
    const plan = dataPlan(steps(['**Datos:**', '- Un pedido vencido']));

    // Assert
    expect(plan).toEqual({ kind: 'agent' });
  });

  it('runs the agent for a PR without «Cómo probar»', () => {
    // Act
    const plan = dataPlan('Arregla el filtro de pedidos.');

    // Assert
    expect(plan).toEqual({ kind: 'agent' });
  });
});
