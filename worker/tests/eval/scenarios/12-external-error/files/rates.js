import { HttpError } from "./http-kit.js";

const RATE_API_URL = process.env.RATE_API_URL ?? "http://127.0.0.1:4100";

export async function usdToKrw() {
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
