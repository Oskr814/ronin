# Cobrar el envío, gratis desde 50 €

El total todavía no incluye el envío.

- El envío cuesta 4,95 €.
- Es gratis si lo que se paga por los productos, ya con el descuento, es de 50 € o más.
- Un carrito sin productos no paga envío.
- `src/cart.js` exporta `shipping(cart)`, en centavos, y `total(cart)` lo incluye.
- El recibo suma una línea justo antes del total: `Envío: 4,95 €`, o `Envío: gratis` cuando no se cobra porque llega a los 50 €. En un carrito sin productos, esa línea no aparece.

Los tests que ya hay sobre el total cambian con esto.
