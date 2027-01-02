export const carts = [
  { id: 1, lines: Array.from({ length: 36 }, (_, n) => ({ itemId: 100 + n, count: 1 + (n % 3) })) },
  { id: 2, lines: Array.from({ length: 36 }, (_, n) => ({ itemId: 200 + n, count: 1 })) },
];
