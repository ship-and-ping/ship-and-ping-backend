import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Hero } from "./Layout";
import { mascotFace, Sheep, SheepImage } from "./Sheep";

afterEach(cleanup);

// T163: 캐릭터(M3 B 보슬보슬, 클레이)는 눈 모양으로만 상태를 보인다.
// 문제 열림 = 문제 눈, AI 조사 진행 중 = 조사 중 눈, 해결 = 웃는 눈, 그 밖 = 평소.
it("문제 상태와 AI 조사 상태를 표정 네 가지로 잇는다", () => {
  expect(mascotFace({ incident: "open" })).toBe("alert");
  for (const ai of ["queued", "collecting", "collected", "calling"] as const)
    expect(mascotFace({ incident: "open", ai })).toBe("look");
  expect(mascotFace({ incident: "open", ai: "done" })).toBe("alert");
  expect(mascotFace({ incident: "open", ai: "failed" })).toBe("alert");
  expect(mascotFace({ incident: "resolved" })).toBe("happy");
  expect(mascotFace({ incident: "resolved", ai: "calling" })).toBe("happy");
  expect(mascotFace({ incident: "quiet" })).toBe("normal");
  expect(mascotFace({})).toBe("normal");
});

it("표정마다 눈 모양이 다른 인라인 그림을 그린다", () => {
  const eyes = (face: "normal" | "alert" | "look" | "happy") => {
    const { container } = render(<Sheep face={face} />);
    const root = container.querySelector(".sheep")!;
    expect(root.getAttribute("data-face")).toBe(face);
    const shape = [...root.querySelectorAll(".sheep-eye, .sheep-eye *")]
      .map(node => node.tagName + [...node.attributes].map(a => a.name + "=" + a.value).join(",")).join(";");
    cleanup();
    return shape;
  };
  const shapes = new Set(["normal", "alert", "look", "happy"].map(f => eyes(f as never)));
  expect(shapes.size).toBe(4);
});

it("큰 문장 카드의 기분이 캐릭터 표정으로 이어진다", () => {
  const face = (mood: "neutral" | "waiting" | "worried" | "relieved" | "investigating") => {
    const { container } = render(<MemoryRouter><Hero title="t" detail="d" mood={mood} /></MemoryRouter>);
    const value = container.querySelector(".hero-card .sheep")!.getAttribute("data-face");
    cleanup();
    return value;
  };
  expect(face("worried")).toBe("alert");
  expect(face("investigating")).toBe("look");
  expect(face("relieved")).toBe("happy");
  expect(face("waiting")).toBe("normal");
  expect(face("neutral")).toBe("normal");
});

it("장식이면 숨기고, 상태를 전하면 표정을 글로 읽어 준다", () => {
  const { container, getByRole } = render(<>
    <Sheep face="alert" />
    <SheepImage face="look" label />
  </>);
  expect(container.querySelector(".sheep")!.getAttribute("aria-hidden")).toBe("true");
  const img = getByRole("img", { name: "AI가 원인을 조사하는 중이에요" });
  expect(img.getAttribute("src")).toContain("look");
  expect(img.getAttribute("srcset")).toMatch(/2x.*3x/);
});

it("PNG 캐릭터는 label이 없으면 장식으로 숨기고, 글을 주면 그 글을 읽는다", () => {
  const { container, getByRole } = render(<>
    <SheepImage face="happy" />
    <SheepImage face="alert" label="모임모아 문제" />
  </>);
  const plain = container.querySelector("img[data-face='happy']")!;
  expect(plain.getAttribute("alt")).toBe("");
  expect(plain.getAttribute("aria-hidden")).toBe("true");
  const named = getByRole("img", { name: "모임모아 문제" });
  expect(named.getAttribute("aria-hidden")).toBeNull();
});

it("여러 개를 그려도 그라데이션·흐림 ID가 겹치지 않는다", () => {
  const { container } = render(<><Sheep /><Sheep face="happy" /></>);
  const ids = [...container.querySelectorAll("[id]")].map(n => n.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBeGreaterThan(0);
});

// T173 수정 1회차: 양 크기를 주면 카드 대신 한 줄(is-line)로 그리지만, 바뀌는 안내 글은 그대로 낭독기가 읽는 status여야 한다.
it("기다림 한 줄(is-line)에서도 안내 글을 role=status로 그리고 글이 바뀌면 같은 status가 새 글을 읽는다", () => {
  const props = { title: "첫 기록을 기다리고 있어요", sheep: [70, 60] as const, mood: "waiting" as const };
  const { container, rerender } = render(<MemoryRouter><Hero {...props} detail="5초마다 확인하고 있어요." /></MemoryRouter>);
  const status = container.querySelector(".hero-card.is-line [role=status]");
  expect(status?.textContent).toBe("5초마다 확인하고 있어요.");
  expect(container.querySelectorAll("[role=status]")).toHaveLength(1);
  expect(container.querySelector(".hero-card.is-line h2")?.textContent).toBe(props.title);
  rerender(<MemoryRouter><Hero {...props} detail="첫 기록이 도착했어요." arrived /></MemoryRouter>);
  expect(container.querySelector(".hero-card.is-line [role=status]")?.textContent).toBe("첫 기록이 도착했어요.");
});
