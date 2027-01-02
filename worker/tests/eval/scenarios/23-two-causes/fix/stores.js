import { HttpError } from "./http-kit.js";

const MAP_API_URL = process.env.MAP_API_URL ?? "http://127.0.0.1:4500";
const stores = [{ id: 1, name: "모퉁이점" }, { id: 2, name: "시장점" }];

export async function nearbyStores(from) {
  let response;
  try {
    response = await fetch(MAP_API_URL + "/distances?from=" + encodeURIComponent(from), { signal: AbortSignal.timeout(600) });
  } catch {
    // 지도 서비스가 늦으면 거리 없이 매장만 보여 준다.
    return stores.map(store => ({ ...store, meters: null }));
  }
  if (!response.ok) throw new HttpError(502, "map service returned " + response.status);
  const { meters } = await response.json();
  return stores.map((store, n) => ({ ...store, meters: meters[n] }));
}
