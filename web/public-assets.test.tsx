import {existsSync, readFileSync} from "node:fs";
import {cleanup, render} from "@testing-library/react";
import {afterEach, expect, it} from "vitest";
import {faceLabel, SheepImage, type MascotFace} from "./src/Sheep";

afterEach(cleanup);

// T163 수정 1: 아이콘 이름을 바꾸거나 지울 때 아직 가리키는 곳이 남으면 잡는다.
// index.html·privacy.html·manifest·sw.js·SheepImage가 가리키는 /경로가 public/에 실제로 있어야 한다.
const linked = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/["'](\/[\w./-]+\.(?:png|css|webmanifest|svg|ico))["']/g)].map(m => m[1]);

function mascotFiles() {
  return (Object.keys(faceLabel) as MascotFace[]).flatMap(face => {
    const img = render(<SheepImage face={face} />).container.querySelector("img")!;
    const files = [img.getAttribute("src")!, ...img.getAttribute("srcset")!.split(",").map(part => part.trim().split(" ")[0])];
    cleanup();
    return files;
  });
}

it("화면·설정이 가리키는 public 그림과 파일이 모두 있다", () => {
  const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as {icons: {src: string}[]};
  const paths = [
    ...linked("index.html"), ...linked("public/privacy.html"), ...linked("public/sw.js"), ...linked("public/offline.html"),
    ...manifest.icons.map(icon => icon.src), ...mascotFiles(),
  ];
  expect(paths).toContain("/icon-mascot-192.png");
  expect(paths).toContain("/mascot/m3b-look-144.png");
  expect(paths.length).toBeGreaterThan(20);
  expect(paths.filter(path => !existsSync("public" + path))).toEqual([]);
});

// T177: 푸시 알림 아이콘은 manifest 아이콘과 같은 캐릭터 그림이어야 한다(옛 보라 글자 로고가 다시 들어오지 않게).
it("서비스 워커 알림 아이콘이 모두 manifest에 있는 그림이다", () => {
  const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as {icons: {src: string}[]};
  const icons = [...readFileSync("public/sw.js", "utf8").matchAll(/icon:\s*"([^"]+)"/g)].map(m => m[1]);
  expect(icons).toHaveLength(2);
  expect(icons.filter(icon => !manifest.icons.some(entry => entry.src === icon))).toEqual([]);
});

// V2-T8: 서비스 워커가 저장하는 오프라인 화면 파일이 public/에 모두 있다(하나라도 없으면 저장이 통째로 실패한다).
it("서비스 워커가 저장하는 오프라인 화면 파일이 모두 있다", () => {
  const sw = readFileSync("public/sw.js", "utf8");
  const page = sw.match(/const offlinePage = "([^"]+)";/)![1];
  const files = [page, ...[...sw.match(/const offlineFiles = \[offlinePage, ([^\]]+)\];/)![1].matchAll(/"([^"]+)"/g)].map(m => m[1])];
  expect(files).toEqual(["/offline.html", "/offline.css", "/offline.js", "/offline-sheep.svg"]);
  expect(files.filter(path => !existsSync("public" + path))).toEqual([]);
});
