import { readSession } from "../../../lib/session.js";

const loans = { 7: [{ title: "작은 배", due: "2027-01-10" }] };

export async function GET(request) {
  const sid = /(?:^|; )sid=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  const session = readSession(sid);
  if (!session) return Response.json({ detail: "login required" }, { status: 401 });
  return Response.json(loans[session.userId] ?? []);
}
