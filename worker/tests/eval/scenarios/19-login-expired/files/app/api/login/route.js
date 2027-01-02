import { createSession } from "../../../lib/session.js";

export async function POST(request) {
  const { userId } = await request.json();
  if (!userId) return Response.json({ detail: "userId is required" }, { status: 400 });
  const cookie = "sid=" + createSession(userId) + "; Path=/; HttpOnly; SameSite=Lax";
  return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
