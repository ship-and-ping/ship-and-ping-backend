import { createHmac, timingSafeEqual } from "node:crypto";

const HOUR = 60 * 60;
const sign = text => createHmac("sha256", process.env.SESSION_SIGNING ?? "local").update(text).digest("base64url");

export function createSession(userId, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ userId, expiresAt: Math.floor(now / 1000) + 12 * HOUR })).toString("base64url");
  return body + "." + sign(body);
}

export function readSession(value, now = Date.now()) {
  const [body, mark] = String(value ?? "").split(".");
  if (!body || !mark) return null;
  const expected = Buffer.from(sign(body)), given = Buffer.from(mark);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const session = JSON.parse(Buffer.from(body, "base64url").toString());
  return session.expiresAt * 1000 < now ? null : session;
}
