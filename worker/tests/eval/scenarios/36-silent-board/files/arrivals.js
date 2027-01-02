import { HttpError } from "./http-kit.js";

const BOARD_API_URL = process.env.BOARD_API_URL ?? "http://127.0.0.1:4600";

export async function arrivals(station) {
  try {
    const response = await fetch(BOARD_API_URL + "/boards/" + encodeURIComponent(station), { signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error("status " + response.status);
    const board = await response.json();
    return board.trains.map(train => ({ line: train.line, minutes: train.minutes }));
  } catch {
    throw new HttpError(500, "cannot show arrivals");
  }
}
