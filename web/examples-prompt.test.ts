import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildConnectPrompt } from "./src/domain";

const copy = (name: string) => new URL("../examples/" + name + "/connect.txt", import.meta.url);
// examples 잡(scripts/verify-local.sh)은 web/만 임시 폴더로 복사해 돌리므로 그때는 사본이 없다. 레포 전체의 web 잡에서 검사한다.
const inRepo = existsSync(copy("with-server"));

// scripts/t10-prompts.mjs와 같은 입력으로 만든 요청문이 공개 사본(examples/*/connect.txt)과 같아야 한다.
it.skipIf(!inRepo).each([["with-server", "sp_srv_", "<SERVER_KEY>"], ["browser-only", "sp_pub_", "<PUBLIC_KEY>"]])(
  "examples/%s/connect.txt는 생성한 연결 요청문과 같다", (name, prefix, placeholder) => {
    const fixture = prefix + "0".repeat(64);
    expect(readFileSync(copy(name), "utf8")).toBe(buildConnectPrompt(fixture, "https://127.0.0.1:58781").replace(fixture, placeholder) + "\n");
  });
