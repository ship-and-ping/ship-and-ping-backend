// 목업 아이콘: web/src/ui.tsx의 paths와 같은 값(24 격자, 선 1.8). <i data-i="이름" data-s="크기"></i>를 SVG로 바꾼다.
// "tune"(앱 설정 제안 아이콘, M6)만 새로 그린 것이다.
const paths = {
  alert: "M12 4 3 20h18Z M12 10v5 M12 17.5v.5",
  bell: "M6 16h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v3.5Z M10 19.5h4",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M18.4 5.6l-2.1 2.1 M7.7 16.3l-2.1 2.1",
  tune: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4",
  user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M4 21a8 8 0 0 1 16 0",
  go: "M9 5l7 7-7 7",
  back: "M15 5l-7 7 7 7",
  down: "M6 9l6 6 6-6",
  ok: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12.5l3 3 5-6",
  wait: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 7v5l3 2",
  more: "M5 12h.01 M12 12h.01 M19 12h.01",
  apps: "M4 4h7v7H4Z M13 4h7v7h-7Z M4 13h7v7H4Z M13 13h7v7h-7Z",
  home: "M4 11 12 4l8 7v9h-5v-6H9v6H4Z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7 M20 4v7h-7",
  lock: "M6 11h12v9H6Z M8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  minus: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12h8",
};
for (const el of document.querySelectorAll("i[data-i]")) {
  const size = Number(el.dataset.s || 20);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", size); svg.setAttribute("height", size); svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", size <= 16 ? 2 : 1.8); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "sp-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[el.dataset.i] || "");
  svg.appendChild(path);
  el.replaceWith(svg);
}
