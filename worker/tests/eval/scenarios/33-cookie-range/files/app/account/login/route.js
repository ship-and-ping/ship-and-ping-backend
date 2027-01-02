import { openSession } from "../../../lib/sessions.js";

export async function POST(request) {
  const { memberId } = await request.json();
  if (!memberId) return Response.json({ detail: "memberId is required" }, { status: 400 });
  const cookie = "visit=" + openSession(memberId) + "; Path=/account; HttpOnly; SameSite=Lax; Max-Age=43200";
  return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
