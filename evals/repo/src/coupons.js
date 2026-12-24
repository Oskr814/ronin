const COUPONS = [
  { code: 'BIENVENIDA', percent: 10 },
  { code: 'VERANO', percent: 25 },
];

export function findCoupon(code) {
  return COUPONS.find((coupon) => coupon.code === code) ?? null;
}
