// T119: fetch(..., { redirect: "error" }) needs the Workers compatibility flag `fetch_redirect_error`
// (default on from compatibility date 2026-12-22). Without it the runtime rejects the call with a
// TypeError before sending anything, while Node accepts it, so the other tests cannot catch it.
// https://developers.cloudflare.com/workers/configuration/compatibility-flags/ ("Reject redirects in fetch")
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("..", import.meta.url));
const FLAG = "fetch_redirect_error";
const DEFAULT_ON = "2026-12-22";
const REDIRECT_ERROR = /\bredirect\s*:\s*["'`]error["'`]/;

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(m?js|ts)$/.test(e.name) ? [p] : [];
  });
}

// Minimal reader for the keys we need: top-level and each [env.NAME] table (not [env.NAME.sub]).
export function compatBlocks(toml) {
  const blocks = new Map([["(top-level)", {}]]);
  let current = blocks.get("(top-level)");
  for (const raw of toml.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      const env = header[1].match(/^env\.([A-Za-z0-9_-]+)$/);
      current = env ? (blocks.set(`[env.${env[1]}]`, {}), blocks.get(`[env.${env[1]}]`)) : null;
      continue;
    }
    if (!current) continue;
    const date = line.match(/^compatibility_date\s*=\s*"([^"]+)"$/);
    if (date) current.date = date[1];
    const flags = line.match(/^compatibility_flags\s*=\s*\[(.*)\]$/);
    if (flags) current.flags = [...flags[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  }
  return blocks;
}

export function redirectErrorProblems(toml) {
  const problems = [];
  for (const [name, b] of compatBlocks(toml)) {
    const flags = b.flags ?? [];
    if (flags.includes("no_" + FLAG)) problems.push(`${name}: no_${FLAG} disables redirect:"error"`);
    else if (!flags.includes(FLAG) && !(b.date && b.date >= DEFAULT_ON))
      problems.push(`${name}: compatibility_date ${b.date ?? "(none)"} needs compatibility_flags = ["${FLAG}"] or a date >= ${DEFAULT_ON}`);
  }
  return problems;
}

test("checker accepts the flag or a late enough date and rejects everything else", () => {
  assert.deepEqual(redirectErrorProblems('compatibility_date = "2026-11-24"\ncompatibility_flags = ["fetch_redirect_error"]\n'), []);
  assert.deepEqual(redirectErrorProblems('compatibility_date = "2026-12-22"\n'), []);
  assert.equal(redirectErrorProblems('compatibility_date = "2026-11-24"\n').length, 1);
  assert.equal(redirectErrorProblems('compatibility_date = "2027-01-01"\ncompatibility_flags = ["no_fetch_redirect_error"]\n').length, 1);
  const prodMissing = 'compatibility_date = "2026-11-24"\ncompatibility_flags = ["fetch_redirect_error"]\n'
    + '[env.production]\ncompatibility_date = "2026-11-24"\n[env.production.vars]\ncompatibility_flags = ["fetch_redirect_error"]\n';
  assert.deepEqual(redirectErrorProblems(prodMissing).map((p) => p.split(":")[0]), ["[env.production]"]);
});

test('every wrangler config allows fetch redirect:"error" when the worker code uses it', () => {
  const users = sources(join(WORKER, "src")).filter((f) => REDIRECT_ERROR.test(readFileSync(f, "utf8")));
  if (users.length === 0) return;
  const configs = readdirSync(WORKER).filter((f) => /^wrangler(\..+)?\.toml$/.test(f));
  assert.ok(configs.includes("wrangler.toml"));
  for (const config of configs) {
    const toml = readFileSync(join(WORKER, config), "utf8");
    if (config === "wrangler.toml") assert.ok(compatBlocks(toml).has("[env.production]"), "wrangler.toml lost [env.production]");
    assert.deepEqual(redirectErrorProblems(toml), [], `${config} (redirect:"error" is used in ${users.map((f) => f.slice(WORKER.length)).join(", ")})`);
  }
});
