import { memberOf } from "../../../lib/sessions.js";

const tickets = { 5: [{ place: "작은 미술관", day: "2027-01-09" }] };

export async function GET(request) {
  const member = memberOf(request.headers.get("cookie"));
  if (!member) return Response.json({ detail: "login required" }, { status: 401 });
  return Response.json(tickets[member] ?? []);
}
