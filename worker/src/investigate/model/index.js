// T112 AI 호출 인터페이스(docs/adr/2026-12-08-ai-agent-stage-a.md 5.1).
// 제공자 하나 = { name, model, investigate({ system, user, schema, timeoutMs }) }.
// 다른 제공자를 붙일 때는 이 표에 파일 하나를 더하고 실행기는 고치지 않는다.
import { gemini } from "./gemini.js";

const providers = { gemini };

/** env.AI_PROVIDER(기본 gemini)로 고른다. 모르는 이름이면 null(조사하지 않음). */
export function chooseModel(env) {
  const name = typeof env?.AI_PROVIDER === "string" && env.AI_PROVIDER.trim() ? env.AI_PROVIDER.trim() : "gemini";
  return Object.hasOwn(providers, name) ? providers[name](env) : null;
}
