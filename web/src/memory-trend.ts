import type { PromptContext } from "./monitor-data";

type FlowRow = NonNullable<PromptContext["flow_minutes"]>[number];
type Point = { at: string; mb: number };

export const num = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? n : undefined;
/** The prompt shows at most eight minute rows. */
export const shownRows = (rows: FlowRow[]) => rows.slice(0, 8).filter(row => Number.isFinite(Date.parse(row.minute_at)));
const hhmm = (at: string) => new Date(Date.parse(at) + 9 * 3_600_000).toISOString().slice(11, 16);
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** A fresh process fills caches and JIT code for a few minutes; that rise is not a leak. */
const memoryWarmupMs = 5 * 60_000;
/**
 * A value under half of the same process's median is a broken measurement, not a GC: trial ④
 * read 19.3 MB between 334.6 MB and the next minutes with the same process start time.
 */
const glitchShare = 0.5;
/**
 * Share of later-minus-earlier pairs that must rise. One noisy dip among seven minutes keeps
 * 20 of 21 pairs rising (trial ④: 239.1 → 217.9 → 251.3 …), while a GC sawtooth whose peaks
 * and floors repeat stays near half.
 */
const risingPairs = 0.8;
/**
 * T153: a small app can leak less than 20 MB over the eight shown minutes (trial ④ of 2026-12-21: 61.1 → 77.8 MB,
 * every minute higher). A rise that nearly never steps back over at least six minutes, by at least 15% and 10 MB,
 * is a leak too; a GC sawtooth or a short warm-up cannot keep 95% of its pairs rising for that long.
 * The 10 MB floor (5 MB at first) leaves out a small server whose heap grows a few MB between major GCs longer
 * than the shown minutes (35 → 41 MB); trial ④ rose 16.7 MB. A longer warm-up was not chosen: trial ④ was read
 * 9 minutes after its process started, and a deploy-time leak is exactly what that would hide.
 */
const strictPairs = 0.95;
const strictMinPoints = 6;
const strictShare = 0.15;
const strictMinMb = 10;
/** A request rise below this many per minute is low-traffic noise, not load that holds buffers. */
const busierMinRpm = 10;

/**
 * More requests hold more buffers, so a sustained rise of requests within the memory span may
 * explain the memory rise too. The mean of the last two measured minutes must stay 1.5x and at
 * least 10 per minute above the first two; a one-minute spike or a 2→4 wobble does not count.
 * With three or fewer measured minutes the first and last single minutes are compared instead.
 * in_flight is left out: it rises when a leak slows the app, so it cannot argue against a leak.
 */
function busierDuring(rows: FlowRow[], from: string, to: string) {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  const seen = rows.filter(row => row.basis && Date.parse(row.minute_at) >= start && Date.parse(row.minute_at) <= end)
    .map(row => num(row.requests)).filter(n => n != null);
  const k = Math.min(2, Math.floor(seen.length / 2));
  if (!k) return false;
  const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;
  const head = mean(seen.slice(0, k)), tail = mean(seen.slice(-k));
  return tail >= head * 1.5 && tail - head >= busierMinRpm;
}

/** Rise over the span by the median of pairwise slopes (Theil–Sen), which one outlier cannot tilt. */
function trend(points: Point[]) {
  let up = 0;
  const slopes: number[] = [];
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    const minutes = (Date.parse(points[j].at) - Date.parse(points[i].at)) / 60_000;
    if (points[j].mb > points[i].mb) up++;
    slopes.push((points[j].mb - points[i].mb) / minutes);
  }
  const span = (Date.parse(points[points.length - 1].at) - Date.parse(points[0].at)) / 60_000;
  return { rising: up / slopes.length, growth: median(slopes) * span };
}

/**
 * A steady rise of one process's memory, robust to measurement noise: at least four minutes
 * after its warm-up once broken values (under half the process median) are set aside, at least
 * 80% of minute pairs rising, and a robust rise of at least 10% and 20 MB over the span; or, for a small app,
 * at least six minutes with 95% of pairs rising and a rise of at least 15% and 10 MB (T153).
 * `busier` marks a rise that sustained extra traffic may explain; it is not called steady.
 */
export function memoryGrowth(rows: PromptContext["flow_minutes"]) {
  if (!Array.isArray(rows)) return null;
  const shown = shownRows(rows);
  const processes = new Map<string, Point[]>();
  for (const row of shown) {
    const mb = num(row.process_mem_mb);
    const started = num(row.process_started_at);
    if (mb == null || (started != null && Date.parse(row.minute_at) < started * 1000 + memoryWarmupMs)) continue;
    const key = JSON.stringify([row.version ?? null, started ?? null]);
    processes.set(key, [...(processes.get(key) ?? []), { at: row.minute_at, mb }]);
  }
  let best: { kept: Point[]; glitches: Point[]; growth: number } | null = null;
  for (const points of processes.values()) {
    if (points.length < 4) continue;
    const floor = median(points.map(point => point.mb)) * glitchShare;
    const kept = points.filter(point => point.mb >= floor);
    if (kept.length < 4) continue;
    const { rising, growth } = trend(kept);
    const first = kept[0], last = kept[kept.length - 1];
    const large = rising >= risingPairs && growth >= Math.max(20, first.mb * 0.1);
    const strict = rising >= strictPairs && kept.length >= strictMinPoints && growth >= Math.max(strictMinMb, first.mb * strictShare);
    if (last.mb <= first.mb || !(large || strict)) continue;
    if (!best || growth > best.growth) best = { kept, glitches: points.filter(point => point.mb < floor), growth };
  }
  if (!best) return null;
  const from = best.kept[0], to = best.kept[best.kept.length - 1];
  const at = (point: Point) => hhmm(point.at) + " " + point.mb.toLocaleString("ko-KR", { maximumFractionDigits: 1 }) + " MB";
  const busier = busierDuring(shown, from.at, to.at);
  const glitch = best.glitches.length
    ? " " + best.glitches.map(at).join("·") + "는 같은 프로세스 값이 갑자기 절반 아래로 떨어져 측정 오류로 보고 뺐어요." : "";
  const summary = "앱 메모리가 꾸준히 늘고 있어요(" + at(from) + " → " + at(to) + ")";
  return {
    line: (busier ? "앱 메모리가 " + at(from) + " → " + at(to) + "로 늘었어요(같은 구간에 요청도 늘어서일 수 있음)." : summary + ".") + glitch,
    /** For the status line; set only when the rise is not explained by traffic. */
    summary: busier ? undefined : summary,
    busier,
    steady: !busier,
  };
}
