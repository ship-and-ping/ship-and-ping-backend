import { allItems } from "../../../lib/catalog.js";

export async function GET() {
  return Response.json(allItems());
}
