import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UpdateNotice } from "./Toast";
import { currentBuild, deployedBuild, useNewVersion, versionPath } from "./update-check";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const respond = (body: unknown, ok = true) =>
  vi.fn().mockResolvedValue({ ok, json: async () => body } as Response);

it("시험·개발 화면은 빌드 ID가 dev라 확인하지 않는다", async () => {
  expect(currentBuild).toBe("dev");
  const read = vi.fn().mockResolvedValue("new");
  const { result } = renderHook(() => useNewVersion("dev", read));
  await act(async () => {});
  expect(read).not.toHaveBeenCalled();
  expect(result.current).toBe(false);
});

it("배포된 빌드 ID를 캐시 없이 읽고, 형식이 다르면 모른다고 한다", async () => {
  const ok = respond({ build: "m4x9-a1b2c3" });
  await expect(deployedBuild(ok)).resolves.toBe("m4x9-a1b2c3");
  expect(ok).toHaveBeenCalledWith(versionPath, { cache: "no-store" });
  // 파일이 없으면 _redirects가 index.html을 돌려준다: JSON이 아니다.
  const html = vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError("<"); } } as unknown as Response);
  await expect(deployedBuild(html)).resolves.toBeUndefined();
  await expect(deployedBuild(respond({ build: "x" }, false))).resolves.toBeUndefined();
  await expect(deployedBuild(respond({ build: 3 }))).resolves.toBeUndefined();
  await expect(deployedBuild(respond({ build: "<script>" }))).resolves.toBeUndefined();
  await expect(deployedBuild(vi.fn().mockRejectedValue(new TypeError("offline")))).resolves.toBeUndefined();
});

it("같은 빌드면 조용하고, 화면으로 돌아왔을 때 새 빌드를 찾으면 알린다", async () => {
  const read = vi.fn().mockResolvedValueOnce("old").mockResolvedValueOnce(undefined).mockResolvedValue("new");
  const { result } = renderHook(() => useNewVersion("old", read));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(result.current).toBe(false);
  // 네트워크가 끊겨 못 읽은 경우도 알리지 않는다.
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(result.current).toBe(false);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(result.current).toBe(true);
  // 찾은 뒤에는 더 묻지 않는다.
  const calls = read.mock.calls.length;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(read).toHaveBeenCalledTimes(calls);
});

it("보이는 동안 5분마다 다시 확인한다", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue("old");
  renderHook(() => useNewVersion("old", read));
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
  expect(read).toHaveBeenCalledTimes(2);
});

it("새 버전 안내는 새로고침 단추를 주고, 닫으면 사라진다", () => {
  const reload = vi.fn();
  render(<UpdateNotice found reload={reload}/>);
  expect(screen.getByText("새 버전이 나왔어요")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
  expect(reload).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "새 버전 안내 닫기" }));
  expect(screen.queryByText("새 버전이 나왔어요")).toBeNull();
});

it("새 버전이 없으면 아무것도 그리지 않는다", () => {
  const { container } = render(<UpdateNotice found={false}/>);
  expect(container.childElementCount).toBe(0);
});
