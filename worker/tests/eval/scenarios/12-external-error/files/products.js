import { HttpError } from "./http-kit.js";

const products = [
  { id: 1, name: "등산 양말", usd: 14 },
  { id: 2, name: "캠핑 머그", usd: 22 },
  { id: 3, name: "접이식 의자", usd: 58 },
];

export const listProducts = () => products;

export function findProduct(id) {
  const product = products.find(item => item.id === id);
  if (!product) throw new HttpError(404, "product not found");
  return product;
}
