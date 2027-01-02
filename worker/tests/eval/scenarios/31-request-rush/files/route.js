import { HttpError } from "./http-kit.js";
import { stops } from "./stops.js";

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** 가장 짧은 길. 한 번에 갈 수 있는 거리는 12다. */
export function planRoute(from, to) {
  if (!stops[from] || !stops[to]) throw new HttpError(404, "stop not found");
  const best = new Array(stops.length).fill(Infinity), before = new Array(stops.length).fill(-1), done = new Set();
  best[from] = 0;
  while (done.size < stops.length) {
    let here = -1;
    for (let n = 0; n < stops.length; n++) if (!done.has(n) && (here < 0 || best[n] < best[here])) here = n;
    done.add(here);
    for (let n = 0; n < stops.length; n++) {
      const step = distance(stops[here], stops[n]);
      if (step <= 12 && best[here] + step < best[n]) {
        best[n] = best[here] + step;
        before[n] = here;
      }
    }
  }
  const path = [];
  for (let n = to; n >= 0; n = before[n]) path.unshift(n);
  return { from, to, length: Math.round(best[to] * 10) / 10, path };
}
