import { HttpError } from "./http-kit.js";

const RATE_API_URL = process.env.RATE_API_URL ?? "http://127.0.0.1:4100";
// 환율 서비스가 답하지 않을 때 마지막으로 받은 값을 쓰는 시간.
const KEEP_MS = 6 * 60 * 60 * 1000;
let last = null;

async function fetchRate() {
  let response;
  try {
    response = await fetch(RATE_API_URL + "/v1/rates?base=USD", { signal: AbortSignal.timeout(3000) });
  } catch {
    throw new HttpError(504, "rate service did not answer");
  }
  if (!response.ok) throw new HttpError(502, "rate service returned " + response.status);
  const { rates } = await response.json();
  return rates.KRW;
}

export async function usdToKrw() {
  try {
    last = { value: await fetchRate(), at: Date.now() };
  } catch (error) {
    if (!last || Date.now() - last.at > KEEP_MS) throw error;
  }
  return last.value;
}
