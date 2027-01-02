const coupons = [
  { id: 1, name: "첫 방문", percent: 10, limits: ["1인 1회"] },
  { id: 2, name: "비 오는 날", percent: 5, limits: ["우산 지참", "당일만"] },
  { id: 3, name: "감사 쿠폰", percent: 15 },
];

export const listCoupons = () => coupons.map(coupon => ({
  id: coupon.id,
  name: coupon.name,
  percent: coupon.percent,
  note: (coupon.limits ?? []).join(", "),
}));
