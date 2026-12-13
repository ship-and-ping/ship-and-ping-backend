/* T122 앱 전용 디자인 시안 — 화면 그리기
   정적 목업이다. 같은 화면을 밝은·어두운·360px 로 여러 번 그리려고 화면마다 함수 하나를 둔다.
   데이터는 T120 캡처와 같은 가짜 데이터(트루바·독서노트·우리동네 장터). 실제 API 를 부르지 않는다. */
(function () {
  "use strict";
  const BRAND = "../../brand/";
  const P = {
    back: '<path d="M15 18l-6-6 6-6"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    bell: '<path d="M6 8a6 6 0 1112 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 004 0"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    alert: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v4M12 17.5v.5"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 10"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    more: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
    apps: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 01-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 010-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 014 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 010 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
    inbox: '<path d="M4 13l2.5-8h11L20 13v6H4z"/><path d="M4 13h5l1 2h4l1-2h5"/>',
    issue: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v4"/>',
    refresh: '<path d="M20 12a8 8 0 11-2.3-5.7"/><path d="M20 4v5h-5"/>',
    wifi: '<path d="M2 8.5a15 15 0 0120 0M5 12a10 10 0 0114 0M8.5 15.5a5 5 0 017 0"/><path d="M12 19h.01"/><path d="M3 3l18 18"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    sparkle: '<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
    slack: '<path d="M9 3a2 2 0 100 4h2V5a2 2 0 00-2-2zM3 9a2 2 0 104 0V7H5a2 2 0 00-2 2zM15 21a2 2 0 100-4h-2v2a2 2 0 002 2zM21 15a2 2 0 10-4 0v2h2a2 2 0 002-2zM9 9h6v6H9z"/>',
  };
  const ic = (n, c = "") => `<svg class="ico ${c}" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
  const pill = s => s === "bad" ? `<span class="pill bad">${ic("alert", "xs")}문제 있어요</span>`
    : s === "ok" ? `<span class="pill ok">${ic("check", "xs")}괜찮아요</span>`
    : s === "fixed" ? `<span class="pill ok">${ic("check", "xs")}해결됐어요</span>`
    : `<span class="pill wait">${ic("clock", "xs")}기록을 기다려요</span>`;
  const leadIcon = s => `<span class="lead ${s}">${ic(s === "bad" ? "alert" : s === "ok" ? "check" : "clock", "s")}</span>`;
  const sheep = cls => `<img class="${cls}" src="${BRAND}sheep.svg" alt="" aria-hidden="true">`;
  const mark = `<img class="mark" src="${BRAND}ship-and-ping-wordmark.png" alt="">`;

  /* 가짜 데이터 (T120 캡처와 같음) */
  const APPS = [
    { name: "트루바", s: "bad", line: "열린 문제 3개 · 장소 목록 보기 느림", last: "1분 전" },
    { name: "독서노트", s: "ok", line: "마지막 기록 1분 전", last: "1분 전" },
    { name: "우리동네 장터", s: "wait", line: "아직 기록이 없어요", last: "기록 없음" },
  ];
  const ISSUES = [
    { f: "장소 목록 보기", from: "0.06", to: "0.19", n: "2,393", at: "오후 6:02" },
    { f: "북마크 목록", from: "0.05", to: "0.19", n: "1,947", at: "오후 6:02" },
    { f: "여행 목록", from: "0.07", to: "0.19", n: "1,501", at: "오후 6:02" },
  ];
  const josa = name => /[가-힣]$/.test(name) && (name.charCodeAt(name.length - 1) - 0xac00) % 28 ? "이" : "가";

  /* ======================= 시안 A: 안드로이드 기본 ======================= */
  const aNav = cur => `<nav class="a-nav" aria-label="아래 탭">
    <a href="#" ${cur === "apps" ? 'aria-current="page"' : ""}><span class="ind">${ic("apps")}</span>내 앱</a>
    <a href="#" ${cur === "issues" ? 'aria-current="page"' : ""}><span class="ind">${ic("issue")}<span class="badge">3</span></span>문제</a>
    <a href="#" ${cur === "settings" ? 'aria-current="page"' : ""}><span class="ind">${ic("gear")}</span>설정</a>
  </nav>`;
  const A = {
    nav: "gb-surface",
    home: () => ({
      body: `<header class="appbar">${mark}<h1>내 앱</h1><span class="tap">${ic("user")}</span></header>
      <div class="body">
        <div class="a-summary">${leadIcon("bad")}<div><b>앱 3개 중 트루바에 문제가 있어요</b><div class="sub">나머지 2개는 괜찮거나 기록을 기다려요</div></div></div>
        <div class="list">${APPS.map(a => `<a class="li" href="#">${leadIcon(a.s)}<span class="t"><b>${a.name}</b><span>${a.line}</span></span><span class="end">${a.s === "bad" ? '<span class="pill bad">3</span>' : ""}${ic("chev", "s")}</span></a>`).join("")}</div>
        <p class="cap13" style="padding:12px 16px">무료 베타는 앱 3개까지예요. 등록 3개 / 3개</p>
      </div>${aNav("apps")}`,
      gb: "surface",
    }),
    overview: () => ({
      body: `<header class="appbar"><span class="tap">${ic("back")}</span><h1>트루바</h1><span class="tap">${ic("refresh")}</span><span class="tap">${ic("more")}</span></header>
      <nav class="a-tabs" aria-label="앱 안 탭"><a aria-current="page">개요</a><a>문제 3</a><a>기능</a><a>서버</a><a>외부 확인</a></nav>
      <div class="body">
        <div class="stack" style="padding-top:16px"><div class="card" style="display:grid;gap:6px">
          ${pill("bad")}<b style="font-size:var(--sp-type-page);line-height:1.35">기능 3개가 느려졌어요</b>
          <span class="sub">평소 0.06초 → 최근 30분 0.19초 · 오후 6:02부터<br>새 버전 63de9fb 배포 뒤 시작됐어요</span></div></div>
        <div class="sec">열린 문제 3개<a href="#">모두 보기</a></div>
        <div class="list">${ISSUES.map(i => `<a class="li" href="#">${leadIcon("bad")}<span class="t"><b>${i.f}${josa(i.f)} 느려졌어요</b><span>평소 ${i.from}초 → ${i.to}초 · ${i.at}부터</span></span><span class="end">${ic("chev", "s")}</span></a>`).join("")}</div>
        <div class="sec">최근 24시간</div>
        <div class="a-grid">
          <div class="card"><span class="sub">사용</span><b>6,486<small style="font-size:14px">건</small></b></div>
          <div class="card"><span class="sub">실패율</span><b>0.2<small style="font-size:14px">%</small></b></div>
          <div class="card"><span class="sub">보통 걸린 시간</span><b style="color:var(--sp-bad-ink)">0.2<small style="font-size:14px">초</small></b></div>
          <div class="card"><span class="sub">서버 CPU</span><b style="color:var(--sp-bad-ink)">100<small style="font-size:14px">%</small></b></div>
        </div>
        <div class="stack" style="padding:16px"><div class="card"><div style="display:flex;justify-content:space-between"><b>사용과 실패</b><span class="cap13">가로로 밀어 보기</span></div>
          <div class="spark" style="margin-top:12px">${bars()}</div></div></div>
      </div>${aNav("apps")}`,
      gb: "surface",
    }),
    issue: () => ({
      body: `<header class="appbar"><span class="tap">${ic("back")}</span><h1>문제</h1><span class="tap">${ic("more")}</span></header>
      <div class="body">
        <div style="padding:20px 16px 8px;display:grid;gap:10px">${pill("bad")}
          <b style="font-size:var(--sp-type-page);line-height:1.35">장소 목록 보기가 느려졌어요</b>
          <div class="cmp"><span class="sub">평소</span><span class="v">0.06<small>초</small></span><span class="arrow">→</span><span class="sub">최근 30분</span><span class="v" style="color:var(--sp-bad-ink)">0.19<small>초</small></span></div>
          <span class="sub">트루바 · 2,393건 · 오후 6:02부터</span></div>
        <div class="sec">AI가 찾은 원인</div>
        <div class="stack"><div class="card" style="display:grid;gap:8px"><b>새 버전 63de9fb에서 장소마다 지도 정보를 따로 조회하도록 바뀌었어요</b>
          <span class="sub">사용이 몰릴 때 서버 CPU가 100%에 닿아 요청이 줄을 서요.</span><span class="mono">src/routes/places.ts 31–44줄</span>
          <a class="btn text" style="justify-self:start;padding:0">보고서 전체 보기</a></div></div>
        <div class="sec">고치는 순서</div>
        <div class="list">
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait" style="font-weight:800">1</span><span class="t"><b>AI에 보낼 내용 복사</b><span>코딩 AI 대화창에 붙여 넣어요</span></span></div>
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait" style="font-weight:800">2</span><span class="t"><b>고친 버전 배포</b></span></div>
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait" style="font-weight:800">3</span><span class="t"><b>쉽앤핑이 확인해요</b><span>고친 버전을 배포하면 여기서 확인해 드려요</span></span></div>
        </div>
        <div style="height:16px"></div>
      </div>
      <div class="a-dock"><button class="btn block">${ic("copy", "s")}AI에 보낼 내용 복사</button></div>`,
      gb: "surface",
    }),
    settings: () => ({
      body: `<header class="appbar">${mark}<h1>설정</h1></header>
      <div class="body">
        <div class="sec">알림 받을 곳 · 트루바</div>
        <div class="list">
          ${swRow("phone", "이 휴대폰", "문제가 생기면 바로 알려요", true)}
          ${swRow("mail", "이메일", "me@example.com", true)}
          ${swRow("slack", "슬랙", "#트루바-알림에 연결됐어요", false)}
        </div>
        <div style="padding:8px 16px"><button class="btn line">시험 알림 보내기</button></div>
        <div class="sec">앱</div>
        <div class="list">
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead wait">${ic("apps", "s")}</span><span class="t"><b>트루바</b><span>알림을 바꿀 앱</span></span><span class="end">${ic("chev", "s")}</span></a>
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead wait">${ic("user", "s")}</span><span class="t"><b>내 계정</b></span><span class="end">${ic("chev", "s")}</span></a>
        </div>
      </div>${aNav("settings")}`,
      gb: "surface",
    }),
  };

  function swRow(icon, t, sub, on) {
    return `<label class="li"><span class="lead wait">${ic(icon, "s")}</span><span class="t"><b>${t}</b><span>${sub}</span></span><span class="sw ${on ? "on" : ""}" role="switch" aria-checked="${on}"></span></label>`;
  }
  function bars() {
    const h = [10, 12, 9, 14, 11, 13, 10, 12, 15, 11, 9, 12, 13, 10, 14, 12, 11, 13, 16, 12, 14, 18, 30, 100];
    return h.map((v, i) => `<i class="${i > 21 ? "hi" : ""}" style="height:${v}%"></i>`).join("");
  }

  /* ======================= 시안 B: 한 문장 상태 ======================= */
  const bTop = (left, right = `<span class="tap">${ic("bell")}</span><span class="tap">${ic("user")}</span>`) =>
    `<div class="b-top">${left}<span class="acts">${right}</span></div>`;
  const bBrand = `<span class="brand"><img src="${BRAND}ship-and-ping-wordmark.png" alt="">쉽앤핑</span>`;
  const issueCard = (i, app) => `<a class="b-issue" href="#"><span class="h">${pill("bad")}<span class="cap13">${app ? app + " · " : ""}${i.at}부터</span></span>
    <b>${i.f}${josa(i.f)} 느려졌어요</b><span class="sub num">평소 ${i.from}초 → 최근 30분 ${i.to}초 (${i.n}건)</span><span class="go">${ic("chev", "s")}</span></a>`;
  const B = {
    home: () => ({
      body: `<div class="body">
        <section class="b-hero">${bTop(bBrand)}
          ${sheep("sheep")}
          <h2>트루바에 문제가 3개 있어요</h2>
          <p>독서노트는 괜찮고, 우리동네 장터는 첫 기록을 기다려요</p>
          <button class="btn hero">트루바 문제 보기</button>
        </section>
        <div class="sec">지금 열린 문제</div>
        <div class="b-stackcards">${ISSUES.slice(0, 2).map(i => issueCard(i, "트루바")).join("")}</div>
        <p class="b-more" style="margin-top:10px">문제 1개 더 · <a href="#" style="color:var(--sp-focus);font-weight:700">모두 보기</a></p>
        <div class="sec">내 앱</div>
        <div class="list">${APPS.map(a => `<a class="li" href="#" style="min-height:var(--app-row-1)"><span class="dot ${a.s}"></span><span class="t"><b>${a.name}</b></span><span class="end">${pill(a.s)}${ic("chev", "s")}</span></a>`).join("")}</div>
        <p class="cap13" style="padding:12px 16px 24px">무료 베타는 앱 3개까지예요 · 등록 3개 / 3개</p>
      </div>`,
      gb: "bg",
    }),
    overview: () => ({
      body: `<div class="body">
        <section class="b-hero">${bTop(`<span class="tap">${ic("back")}</span>`, `<span class="tap">${ic("more")}</span>`)}
          ${sheep("sheep")}
          <h2>기능 3개가 느려졌어요</h2>
          <p>새 버전 63de9fb 배포 뒤 오후 6:02부터</p>
          <div class="chips" role="tablist" aria-label="앱 고르기">
            <span class="b-chip" aria-current="true"><span class="dot bad"></span>트루바</span>
            <span class="b-chip"><span class="dot ok"></span>독서노트</span>
            <span class="b-chip"><span class="dot wait"></span>우리동네 장터</span>
          </div>
        </section>
        <div class="sec">열린 문제 3개</div>
        <div class="b-stackcards">${ISSUES.map(i => issueCard(i)).join("")}</div>
        <div class="sec">더 보기</div>
        <div class="list">
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead wait">${ic("chart", "s")}</span><span class="t"><b>사용·속도 그래프</b><span>사용 6,486건 · 실패 0.2%</span></span><span class="end">${ic("chev", "s")}</span></a>
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead wait">${ic("apps", "s")}</span><span class="t"><b>기능 7개</b><span>문제 3 · 괜찮아요 4</span></span><span class="end">${ic("chev", "s")}</span></a>
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead bad">${ic("alert", "s")}</span><span class="t"><b>서버 상태</b><span>CPU 100% · 메모리 61%</span></span><span class="end">${ic("chev", "s")}</span></a>
          <a class="li" href="#" style="min-height:var(--app-row-1)"><span class="lead wait">${ic("gear", "s")}</span><span class="t"><b>외부 확인 · 앱 설정</b></span><span class="end">${ic("chev", "s")}</span></a>
        </div><div style="height:24px"></div>
      </div>`,
      gb: "bg",
    }),
    issue: () => ({
      body: `<div class="body">
        <section class="b-hero">${bTop(`<span class="tap">${ic("back")}</span>`, `<span class="tap">${ic("more")}</span>`)}
          <p style="margin-top:-4px">트루바 · 오후 6:02부터 · 2,393건</p>
          <h2 style="margin-right:0">장소 목록 보기가 느려졌어요</h2>
          <div class="cmp" style="color:var(--sp-hero-ink)"><span style="color:var(--sp-hero-ink-2)">평소</span><span class="v">0.06<small>초</small></span><span style="color:var(--sp-hero-ink-2)">→ 최근 30분</span><span class="v" style="color:var(--sp-bad)">0.19<small>초</small></span></div>
        </section>
        <div class="sec">AI가 찾은 원인</div>
        <div class="stack"><div class="card" style="display:grid;gap:8px"><b>새 버전 63de9fb에서 장소마다 지도 정보를 따로 조회하도록 바뀌었어요</b>
          <span class="sub">사용이 몰릴 때 서버 CPU가 100%에 닿아 요청이 줄을 서요.</span>
          <details><summary class="sub" style="min-height:var(--app-touch);display:flex;align-items:center">근거와 확인할 것</summary><span class="mono">src/routes/places.ts 31–44줄</span></details></div></div>
        <div class="sec">고치는 순서</div>
        <div class="stack"><div class="b-steps">
          <div class="b-step now"><i>1</i><div><b>AI에 보낼 내용 복사</b><span>코딩 AI 대화창에 붙여 넣어요</span></div></div>
          <div class="b-step"><i>2</i><div><b>고친 버전 배포</b><span>배포는 쉽앤핑 밖에서 해요</span></div></div>
          <div class="b-step"><i>3</i><div><b>쉽앤핑이 확인해요</b><span>고친 버전을 배포하면 여기서 확인해 드려요</span></div></div>
        </div></div>
        <div style="padding:8px 16px 16px"><button class="btn text" style="padding:0">문제 아님으로 닫기</button><div class="cap13">닫으면 24시간 동안 다시 알리지 않아요</div></div>
      </div>
      <div class="b-dock"><button class="btn block">${ic("copy", "s")}AI에 보낼 내용 복사</button><span class="cap13" style="text-align:center">비밀 키·개인정보는 가린 뒤 복사돼요</span></div>`,
      gb: "bg",
    }),
    settings: () => {
      const home = B.home().body;
      return {
        body: home.replace(/<\/div>$/, "") + `</div>
        <div class="scrim"></div>
        <section class="sheet" role="dialog" aria-label="알림 설정"><div class="grab"></div><h3>트루바 알림 받을 곳</h3>
          <div class="list">${swRow("phone", "이 휴대폰", "문제가 생기면 바로 알려요", true)}${swRow("mail", "이메일", "me@example.com", true)}${swRow("slack", "슬랙", "#트루바-알림에 연결됐어요", false)}</div>
          <div style="padding:8px 16px 16px;display:flex;gap:8px"><button class="btn line">시험 알림 보내기</button><button class="btn text">앱 고르기</button></div>
        </section>`,
        gb: "surface",
      };
    },
  };

  /* ======================= 시안 C: 받은 알림 ======================= */
  const cNav = cur => `<nav class="c-nav" aria-label="아래 탭">
    <a href="#" ${cur === "inbox" ? 'aria-current="page"' : ""}>${ic("inbox")}<span class="badge">2</span>받은 알림</a>
    <a href="#" ${cur === "apps" ? 'aria-current="page"' : ""}>${ic("apps")}내 앱</a>
    <a href="#" ${cur === "settings" ? 'aria-current="page"' : ""}>${ic("gear")}설정</a></nav>`;
  const ev = (time, app, text, s, extra = "", cls = "") => `<a class="c-ev ${s} ${cls}" href="#"><time>${time}</time><span class="t"><span class="app">${app}</span><b>${text}</b>${extra}</span></a>`;
  const C = {
    inbox: () => ({
      body: `<header class="appbar">${mark}<h1>받은 알림</h1><span class="tap">${ic("user")}</span></header>
      <div class="body">
        <a class="c-pin" href="#">${ic("alert")}<span class="t"><b>지금 열린 문제 3개</b><br><span>트루바 · 오후 6:02부터</span></span>${ic("chev", "s")}</a>
        <div class="c-chips"><span class="c-chip" aria-pressed="true">전체</span><span class="c-chip" aria-pressed="false">열린 문제</span><span class="c-chip" aria-pressed="false">해결</span><span class="c-chip" aria-pressed="false">트루바</span></div>
        <div class="c-day">오늘</div>
        ${ev("오후 6:02", "트루바", "장소 목록 보기가 느려졌어요", "bad", '<span class="sub num">평소 0.06초 → 0.19초</span>', "unread")}
        ${ev("오후 6:02", "트루바", "북마크 목록이 느려졌어요", "bad", '<span class="sub num">평소 0.05초 → 0.19초</span>', "unread")}
        ${ev("오후 6:02", "트루바", "여행 목록이 느려졌어요", "bad", '<span class="sub num">평소 0.07초 → 0.19초</span>')}
        ${ev("오전 9:10", "독서노트", "로그인 실패가 해결됐어요", "ok", '<span class="sub">업데이트 후 15건 모두 성공했어요</span>')}
        <div class="c-day">어제</div>
        ${ev("오후 11:40", "독서노트", "로그인에서 실패가 늘었어요", "bad", '<span class="sub">30분 20건 중 6건 실패</span>')}
        ${ev("오후 2:15", "우리동네 장터", "연결했어요. 첫 기록을 기다려요", "", "")}
      </div>${cNav("inbox")}`,
      gb: "surface",
    }),
    apps: () => ({
      body: `<header class="appbar">${mark}<h1>내 앱</h1></header>
      <div class="body"><div class="c-tiles">
        ${APPS.map(a => `<a class="c-tile" href="#">${pill(a.s)}<b>${a.name}</b><span class="sub">${a.s === "bad" ? '<span class="cnt" style="color:var(--sp-bad-ink)">3</span> 열린 문제' : a.s === "ok" ? "마지막 기록 1분 전" : "기록 없음"}</span></a>`).join("")}
        <a class="c-tile" href="#" style="border-style:dashed;place-content:center;justify-items:center;color:var(--sp-ink-2)">${ic("plus")}<span class="sub">앱 3개 / 3개<br>무료 베타 한도</span></a>
      </div></div>${cNav("apps")}`,
      gb: "surface",
    }),
    overview: () => ({
      body: `<header class="appbar"><span class="tap">${ic("back")}</span><h1>트루바</h1><span class="tap">${ic("more")}</span></header>
      <div class="body">
        <div class="stack" style="padding-top:16px"><div class="card" style="display:grid;gap:6px">${pill("bad")}<b style="font-size:var(--sp-type-page);line-height:1.35">기능 3개가 느려졌어요</b><span class="sub">사용 6,486건 · 실패 0.2% · 서버 CPU 100%</span></div></div>
        <div class="c-chips"><span class="c-chip" aria-pressed="true">이 앱의 알림</span><span class="c-chip" aria-pressed="false">기능</span><span class="c-chip" aria-pressed="false">그래프</span><span class="c-chip" aria-pressed="false">서버</span></div>
        <div class="c-day">오늘</div>
        ${ev("오후 6:02", "", "장소 목록 보기가 느려졌어요", "bad", '<span class="sub num">평소 0.06초 → 0.19초</span>', "unread")}
        ${ev("오후 6:02", "", "북마크 목록이 느려졌어요", "bad", '<span class="sub num">평소 0.05초 → 0.19초</span>', "unread")}
        ${ev("오후 6:02", "", "여행 목록이 느려졌어요", "bad", '<span class="sub num">평소 0.07초 → 0.19초</span>')}
        ${ev("오전 7:10", "", "새 버전 63de9fb을 감지했어요", "", "")}
        <div class="c-day">지난주</div>
        ${ev("12월 9일", "", "로그인에서 실패가 해결됐어요", "ok", "")}
      </div>${cNav("apps")}`,
      gb: "surface",
    }),
    issue: () => ({
      body: `<header class="appbar"><span class="tap">${ic("back")}</span><h1>장소 목록 보기</h1><span class="tap">${ic("more")}</span></header>
      <div class="body">
        <div style="padding:16px;display:grid;gap:8px;background:var(--sp-surface);border-bottom:1px solid var(--sp-line)">${pill("bad")}<b style="font-size:var(--sp-type-page);line-height:1.35">장소 목록 보기가 느려졌어요</b>
          <div class="cmp"><span class="sub">평소</span><span class="v">0.06<small>초</small></span><span class="arrow">→</span><span class="v" style="color:var(--sp-bad-ink)">0.19<small>초</small></span><span class="sub">2,393건</span></div></div>
        <div class="c-day">이 문제의 흐름</div>
        ${ev("오전 7:10", "새 버전", "63de9fb을 배포했어요", "", "")}
        ${ev("오후 6:02", "감지", "평소보다 3배 느려졌어요", "bad", "")}
        ${ev("오후 6:02", "알림", "이 휴대폰과 이메일로 알렸어요", "bad", "")}
        ${ev("오후 6:05", "AI 보고서", "장소마다 지도 정보를 따로 조회하도록 바뀌었어요", "bad", '<span class="sub">src/routes/places.ts 31–44줄</span><span class="btn text" style="padding:0;justify-content:flex-start">보고서 전체 보기</span>')}
        ${ev("지금", "다음 할 일", "AI에 보낼 내용을 복사해 코딩 AI에 붙여 넣어요", "", '<span class="sub">고친 버전을 배포하면 여기서 확인해 드려요</span>', "now")}
        <div style="height:12px"></div>
      </div>
      <div class="a-dock"><button class="btn block">${ic("copy", "s")}AI에 보낼 내용 복사</button></div>`,
      gb: "surface",
    }),
    settings: () => ({
      body: `<header class="appbar">${mark}<h1>설정</h1></header>
      <div class="body">
        <div class="sec">어떤 알림을 받을까요</div>
        <div class="list">
          ${swRow("alert", "문제가 생겼을 때", "느려짐·실패", true)}
          ${swRow("check", "해결됐을 때", "업데이트 후 확인이 끝나면", true)}
          ${swRow("clock", "더 나빠졌을 때만 다시", "같은 문제는 한 번만 알려요", true)}
        </div>
        <div class="sec">받을 곳</div>
        <div class="list">${swRow("phone", "이 휴대폰", "앱 알림", true)}${swRow("mail", "이메일", "me@example.com", true)}${swRow("slack", "슬랙", "#트루바-알림", false)}</div>
        <div style="height:16px"></div>
      </div>${cNav("settings")}`,
      gb: "surface",
    }),
  };

  /* ======================= 상태 화면 (시안 B 기준) ======================= */
  const S = {
    loading: () => ({
      body: `<div class="body"><section class="b-hero" aria-busy="true">${bTop(bBrand)}
        <div class="skel" style="height:34px;width:78%;margin-top:8px;background:var(--sp-hero-hover)"></div>
        <div class="skel" style="height:34px;width:52%;margin-top:10px;background:var(--sp-hero-hover)"></div>
        <div class="skel" style="height:18px;width:64%;margin-top:14px;background:var(--sp-hero-hover)"></div></section>
        <div class="sec"><span class="skel" style="width:120px;height:20px;display:block"></span></div>
        <div class="b-stackcards">${'<div class="skel" style="height:108px;border-radius:16px"></div>'.repeat(2)}</div>
        <div class="sec"><span class="skel" style="width:80px;height:20px;display:block"></span></div>
        <div class="stack">${'<div class="skel" style="height:44px"></div>'.repeat(3)}</div></div>`,
      gb: "bg",
    }),
    allok: () => ({
      body: `<div class="body"><section class="b-hero">${bTop(bBrand)}${sheep("sheep")}
        <h2>다 괜찮아요</h2><p>앱 3개 모두 평소 속도로 돌고 있어요<br>마지막 기록 1분 전</p></section>
        <div class="sec">내 앱</div>
        <div class="list">${[["트루바", "ok"], ["독서노트", "ok"], ["우리동네 장터", "wait"]].map(([n, s]) => `<a class="li" href="#" style="min-height:var(--app-row-1)"><span class="dot ${s}"></span><span class="t"><b>${n}</b></span><span class="end">${pill(s)}${ic("chev", "s")}</span></a>`).join("")}</div>
        <p class="cap13" style="padding:12px 16px">문제가 생기면 이 휴대폰으로 알려 드려요</p></div>`,
      gb: "bg",
    }),
    empty: () => ({
      body: `<div class="body"><section class="b-hero">${bTop(bBrand)}${sheep("sheep")}
        <h2>아직 등록한 앱이 없어요</h2><p>앱을 등록하면 연결 요청문을 드려요</p>
        <button class="btn hero">앱 등록하기</button></section>
        <p class="sub" style="padding:20px 16px">연결은 PC에서 하는 게 편해요. 휴대폰에서 등록하고 요청문을 PC로 보내도 돼요.</p></div>`,
      gb: "bg",
    }),
    waiting: () => ({
      body: `<div class="body"><section class="b-hero">${bTop(`<span class="tap">${ic("back")}</span>`, `<span class="tap">${ic("more")}</span>`)}${sheep("sheep")}
        <h2>첫 기록을 기다리고 있어요</h2><p>우리동네 장터 · 연결을 마치고 앱을 한 번 써 보세요</p>
        <button class="btn hero">연결 다시 보기</button></section>
        <div class="sec">기록이 안 와요?</div>
        <div class="list">
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait">1</span><span class="t"><b>배포했나요</b></span></div>
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait">2</span><span class="t"><b>앱을 한 번 써 봤나요</b></span></div>
          <div class="li" style="min-height:var(--app-row-1)"><span class="lead wait">3</span><span class="t"><b>AI에 확인 문장을 붙여 넣었나요</b></span></div>
        </div></div>`,
      gb: "bg",
    }),
    error: () => ({
      body: `<div class="body"><section class="b-hero">${bTop(bBrand)}
        <h2 style="margin-right:0">앱 목록을 불러오지 못했어요</h2><p>잠시 뒤 다시 불러와 주세요. 이미 받은 알림은 그대로 있어요.</p>
        <button class="btn hero">${ic("refresh", "s")}다시 불러오기</button></section>
        <p class="sub" style="padding:20px 16px">계속 안 되면 브라우저에서 ship-and-ping.pages.dev를 열어 확인해 보세요.</p></div>`,
      gb: "bg",
    }),
    offline: () => ({
      body: `<div style="flex:none;display:flex;gap:10px;align-items:center;padding:10px 16px;background:var(--sp-wait-soft);color:var(--sp-ink);font-size:var(--sp-type-sub)" role="status">${ic("wifi", "s")}<span style="flex:1">인터넷이 끊겼어요. 마지막으로 받은 내용이에요 (오후 6:10)</span></div>`
        + B.home().body.replace('<button class="btn hero">트루바 문제 보기</button>', '<button class="btn hero">트루바 문제 보기</button><p style="margin-top:10px">연결되면 저절로 새로 불러와요</p>'),
      gb: "bg",
    }),
    login: () => ({
      body: `<div class="body"><section class="b-hero" style="padding-bottom:28px">${bTop(bBrand, "")}${sheep("sheep")}
        <h2>다시 로그인해 주세요</h2><p>로그인하면 보던 화면으로 돌아가요</p></section>
        <div style="padding:20px 16px;display:grid;gap:14px">
          <label style="display:grid;gap:6px;font-weight:700">이메일<input style="font:inherit;font-size:16px;min-height:52px;border-radius:12px;border:1px solid var(--sp-line-strong);padding:0 14px;background:var(--sp-surface);color:var(--sp-ink)" value="me@example.com" inputmode="email" autocapitalize="none"></label>
          <button class="btn block">이메일로 로그인 번호 받기</button>
          <button class="btn text">비밀번호로 로그인</button>
        </div></div>`,
      gb: "bg",
    }),
  };

  /* 당겨서 새로고침 3장면 (시안 B) */
  const PTR = {
    pull: () => ({ body: ptrFrame(36, "") , gb: "bg" }),
    armed: () => ({ body: ptrFrame(72, "") , gb: "bg" }),
    going: () => ({ body: ptrFrame(56, "going"), gb: "bg" }),
  };
  function ptrFrame(px, cls) {
    const rot = Math.round(px / 72 * 270);
    return `<div class="body"><section class="b-hero" style="padding-top:${8 + px}px">
      <div class="ptr ${cls}" style="position:absolute;left:0;right:0;top:${Math.max(8, px - 44)}px"><span class="spin"><svg viewBox="0 0 24 24" class="ico" style="transform:rotate(${rot}deg);opacity:${Math.min(1, px / 72)}">${P.refresh}</svg></span></div>
      ${bTop(bBrand)}${sheep("sheep")}<h2>트루바에 문제가 3개 있어요</h2><p>독서노트는 괜찮고, 우리동네 장터는 첫 기록을 기다려요</p></section>
      <div class="sec">지금 열린 문제</div><div class="b-stackcards">${ISSUES.slice(0, 2).map(i => issueCard(i, "트루바")).join("")}</div></div>`;
  }

  /* 지금 화면(웹을 390px로 연 모습) */
  const BEFORE = name => theme => ({
    body: `<div class="body"><img src="before/${name}-390${theme === "dark" ? "-dark" : ""}.jpg" alt="지금 화면 ${name} 390px 캡처(T120)"></div>`,
    gb: "white",
  });

  const ALL = { A, B, C, S, PTR,
    before: { apps: BEFORE("apps"), overview: BEFORE("overview"), issue: BEFORE("issue"), notifications: BEFORE("notifications") } };

  function phone(set, screen, opts = {}) {
    const theme = opts.theme || "light";
    const fn = ALL[set][screen];
    const out = fn(theme);
    const gb = out.gb === "surface" ? "var(--sp-surface)" : out.gb === "white" ? "#fff" : "var(--sp-bg)";
    return `<div class="cell"><div class="cap">${opts.cap || ""}${opts.sub ? `<small>${opts.sub}</small>` : ""}</div>
      <div class="phone ${set === "before" ? "before" : ""}" data-w="${opts.w || 390}" data-theme="${theme}">
        <div class="screen" data-theme="${theme}">
          <div class="sbar"><span>6:12</span><i><b></b><b></b></i></div>
          ${out.body}
          <div class="gbar" style="--gb:${gb}"></div>
        </div></div></div>`;
  }

  /* data-row="세트:화면:캡션|세트:화면:캡션" data-theme data-w 로 한 줄을 그린다 */
  function renderRows() {
    document.querySelectorAll("[data-row]").forEach(row => {
      const theme = row.dataset.theme || "light";
      const w = row.dataset.w || 390;
      row.classList.add("row");
      row.innerHTML = row.dataset.row.split("|").map(spec => {
        const [set, screen, cap, sub] = spec.split(":");
        return phone(set.trim(), screen.trim(), { theme, w, cap, sub });
      }).join("");
    });
  }
  document.addEventListener("DOMContentLoaded", renderRows);
})();
