import { describe, expect, it } from 'vitest';
import { dataScriptOf, validScriptCommand } from '../preview/script.js';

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
