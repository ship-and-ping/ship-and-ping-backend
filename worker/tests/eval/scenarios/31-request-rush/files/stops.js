export const stops = Array.from({ length: 900 }, (_, id) => ({ id, name: "정류장 " + id, x: (id % 30) * 8, y: Math.floor(id / 30) * 8 }));
