// Los montos son enteros, en centavos.

export const percentOf = (cents, percent) => Math.round((cents * percent) / 100);

export function format(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const units = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, '0');

  return `${sign}${units},${rest} €`;
}
