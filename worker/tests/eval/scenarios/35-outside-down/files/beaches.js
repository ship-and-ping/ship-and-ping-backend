import { HttpError } from "./http-kit.js";

export const beaches = [
  { id: 1, name: "조약돌 해변", code: "T01" },
  { id: 2, name: "솔숲 해변", code: "T02" },
];

export function findBeach(id) {
  const beach = beaches.find(item => item.id === id);
  if (!beach) throw new HttpError(404, "beach not found");
  return beach;
}
