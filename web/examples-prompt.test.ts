import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildConnectPrompt } from "./src/domain";

// scripts/t10-prompts.mjs와 같은 입력으로 만든 요청문이 공개 사본(examples/*/connect.txt)과 같아야 한다.
it.each([["with-server", "sp_srv_", "<SERVER_KEY>"], ["browser-only", "sp_pub_", "<PUBLIC_KEY>"]])(
  "examples/%s/connect.txt는 생성한 연결 요청문과 같다", (name, prefix, placeholder) => {
    const fixture = prefix + "0".repeat(64);
    const copy = readFileSync(new URL("../examples/" + name + "/connect.txt", import.meta.url), "utf8");
    expect(copy).toBe(buildConnectPrompt(fixture, "https://127.0.0.1:58781").replace(fixture, placeholder) + "\n");
  });
