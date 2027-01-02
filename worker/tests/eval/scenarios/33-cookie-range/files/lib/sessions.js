import { randomUUID } from "node:crypto";

const sessions = new Map();

export function openSession(memberId) {
  const id = randomUUID();
  sessions.set(id, memberId);
  return id;
}

export function memberOf(cookieHeader) {
  const id = /(?:^|; )visit=([^;]+)/.exec(cookieHeader ?? "")?.[1];
  return sessions.get(id) ?? null;
}
