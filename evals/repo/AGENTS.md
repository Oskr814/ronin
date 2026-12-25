# shoppingcart

Un carrito de compras: lee sus líneas, aplica un cupón y escribe el recibo. JavaScript sin dependencias.

- **Los montos son enteros, en centavos.** Solo `src/money.js` los convierte a texto o los redondea.
- **Los textos que lee una persona van en español.**
- **Cada cambio lleva su test** en `test/`, con `node:test`. `npm test` los corre todos.
- **No se agregan dependencias.**
- **Los commits** siguen `tipo(alcance): descripción`, en español: `fix(recibo): …`, `feat(carrito): …`.
