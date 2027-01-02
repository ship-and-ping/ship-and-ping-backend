const items = [
  { id: 1, title: "원목 의자", price: 15000 },
  { id: 2, title: "자전거 바구니", price: 8000 },
];

export async function GET() {
  return Response.json(items);
}
