// Lee las líneas de un carrito de un CSV: nombre;precio;cantidad

function parsePrice(text) {
  return Math.round(Number(text.trim().replace(',', '.')) * 100);
}

export function parseCart(csv) {
  const lines = csv
    .split('\n')
    .filter((row) => row.trim() !== '')
    .map((row) => {
      const [name, price, quantity] = row.split(';');

      return { name: name.trim(), price: parsePrice(price), quantity: Number(quantity) };
    });

  return { lines };
}
