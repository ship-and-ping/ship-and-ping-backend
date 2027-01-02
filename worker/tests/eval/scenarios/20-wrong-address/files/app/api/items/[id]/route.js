import { findItem } from "../../../../lib/catalog.js";

export async function GET(request, { params }) {
  const { id } = await params;
  const item = findItem(id);
  return item ? Response.json(item) : Response.json({ detail: "item not found" }, { status: 404 });
}
