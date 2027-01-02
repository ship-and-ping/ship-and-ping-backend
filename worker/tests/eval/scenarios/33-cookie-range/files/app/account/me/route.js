import { memberOf } from "../../../lib/sessions.js";

export async function GET(request) {
  const member = memberOf(request.headers.get("cookie"));
  if (!member) return Response.json({ detail: "login required" }, { status: 401 });
  return Response.json({ memberId: member });
}
