import { HttpError } from "./http-kit.js";

const TIDE_API_URL = process.env.TIDE_API_URL ?? "http://127.0.0.1:4500";

export async function tideOf(code) {
  const response = await fetch(TIDE_API_URL + "/tides/" + code, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new HttpError(502, "tide service answered " + response.status);
  const { high, low } = await response.json();
  return { high, low };
}
