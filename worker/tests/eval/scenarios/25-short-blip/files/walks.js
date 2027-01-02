import { read } from "./storage.js";

export async function listWalks() {
  const walks = await read("walks");
  return walks.sort((a, b) => b.meters - a.meters);
}
