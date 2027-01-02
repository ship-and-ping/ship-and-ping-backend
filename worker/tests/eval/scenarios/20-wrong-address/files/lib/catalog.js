const rows = [
  { id: 11, name: "전동 드릴", days: 3 },
  { id: 12, name: "사다리", days: 2 },
  { id: 13, name: "줄자", days: 7 },
];

export const allItems = () => rows.map(({ id, name }) => ({ id, name }));
export const findItem = id => rows.find(row => String(row.id) === id) ?? null;
