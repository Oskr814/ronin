const COUPONS = [
  { code: 'BIENVENIDA', percent: 10 },
  { code: 'VERANO', percent: 25 },
];

export function findCoupon(code) {
  const wanted = code.trim().toUpperCase();

  return COUPONS.find((coupon) => coupon.code === wanted) ?? null;
}
