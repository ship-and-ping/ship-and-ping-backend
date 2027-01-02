import { HttpError } from "./http-kit.js";

const MAP_API_URL = process.env.MAP_API_URL ?? "http://127.0.0.1:4500";
const stores = [{ id: 1, name: "모퉁이점" }, { id: 2, name: "시장점" }];

export async function nearbyStores(from) {
  let response;
  try {
    response = await fetch(MAP_API_URL + "/distances?from=" + encodeURIComponent(from), { signal: AbortSignal.timeout(8000) });
  } catch {
    throw new HttpError(504, "map service did not answer");
  }
  if (!response.ok) throw new HttpError(502, "map service returned " + response.status);
  const { meters } = await response.json();
  return stores.map((store, n) => ({ ...store, meters: meters[n] }));
}
