import { describe, expect, it } from 'vitest';
import { csvOf, hours } from './csv.js';

describe('a table as CSV', () => {
  it('keeps numbers as numbers, leaves what is missing empty, and quotes what needs it', () => {
    // Act
    const csv = csvOf(
      ['Persona', 'Mediana (h)', 'Nota'],
      [
        ['ana-dev', 1.5, 'dijo "sí", y ya'],
        ['luis-qa', null, 'dos\nlíneas'],
        ['eva', -2, undefined],
      ],
    );

    // Assert
    expect(csv).toBe('Persona,Mediana (h),Nota\r\nana-dev,1.5,"dijo ""sí"", y ya"\r\nluis-qa,,"dos\nlíneas"\r\neva,-2,');
  });

  it('writes as text what a spreadsheet would run as a formula', () => {
    // Act
    const csv = csvOf(['Cuenta'], [['=HYPERLINK("https://example.test")'], ['@suma'], ['+1'], ['-1']]);

    // Assert
    expect(csv.split('\r\n').slice(1)).toEqual([`"'=HYPERLINK(""https://example.test"")"`, "'@suma", "'+1", "'-1"]);
  });

  it('gives times in hours', () => {
    // Act
    const given = [hours(5_400_000), hours(null), hours(undefined)];

    // Assert
    expect(given).toEqual([1.5, null, null]);
  });
});
