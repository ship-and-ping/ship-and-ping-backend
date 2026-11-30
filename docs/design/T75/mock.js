/* T75 화면 개편 시안 — 세 시안이 함께 쓰는 화면 그리기.
   각 HTML 파일은 <body data-variant="a|b|c" data-screen="overview|issues|issue|features|page"> 만 정하고,
   메뉴를 누르면 다른 HTML 파일로 이동한다(주소가 바뀌고 뒤로 가기가 된다).
   숫자는 2026-11-30 트루바 300명 부하 사례를 본뜬 예시다. 실제 운영 DB 값이 아니다. */
(function () {
  const q = new URLSearchParams(location.search);
  const V = document.body.dataset.variant;
  const S = document.body.dataset.screen;
  const dark = q.get("theme") === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const U = V.toUpperCase();
  const to = (screen, p) => screen + "-" + U + ".html" + (p || dark ? "?" + [p && "p=" + p, dark && "theme=dark"].filter(Boolean).join("&") : "");

  const P = {
    home: "M4 11 12 4l8 7v9h-5v-6H9v6H4Z",
    alert: "M12 4 3 20h18Z M12 10v5 M12 17.5v.5",
    list: "M4 6h16 M4 12h16 M4 18h16",
    server: "M4 5h16v6H4Z M4 13h16v6H4Z M8 8h.01 M8 16h.01",
    globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
    bell: "M6 16h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v3.5Z M10 19.5h4",
    gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M18.4 5.6l-2.1 2.1 M7.7 16.3l-2.1 2.1",
    user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M4 21a8 8 0 0 1 16 0",
    out: "M10 4H5v16h5 M15 8l4 4-4 4 M19 12H9",
    go: "M9 5l7 7-7 7",
    back: "M15 5l-7 7 7 7",
    down: "M6 9l6 6 6-6",
    ok: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12.5l3 3 5-6",
    wait: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 7v5l3 2",
    copy: "M9 9h11v11H9Z M5 15V4h11",
    menu: "M4 7h16 M4 12h16 M4 17h16",
    more: "M5 12h.01 M12 12h.01 M19 12h.01",
    refresh: "M20 12a8 8 0 1 1-2.4-5.7 M20 4v5h-5",
    check: "M5 12.5l4.5 4.5L19 7.5",
    apps: "M4 4h7v7H4Z M13 4h7v7h-7Z M4 13h7v7H4Z M13 13h7v7h-7Z",
    users: "M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z M2.5 20a6.5 6.5 0 0 1 13 0 M16 5.5a3.5 3.5 0 0 1 0 6.5 M18 14.5a6.5 6.5 0 0 1 3.5 5.5",
    x: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M9 9l6 6 M15 9l-6 6",
  };
  const ic = (n, s = 20, w = 1.8) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[n]}"/></svg>`;
  const st = (k) => ({
    bad: `<span class="st bad">${ic("alert", 15, 2)}문제 있어요</span>`,
    ok: `<span class="st ok">${ic("ok", 15, 2)}괜찮아요</span>`,
    wait: `<span class="st wait">${ic("wait", 15, 2)}사용을 기다려요</span>`,
  })[k];

  /* ---------- 예시 데이터 ---------- */
  const features = [
    { n: "장소 목록 보기", s: "bad", use: "7,183", fail: "21", now: "0.19초", base: "0.06초" },
    { n: "북마크 목록", s: "bad", use: "5,912", fail: "17", now: "0.16초", base: "0.05초" },
    { n: "여행 목록", s: "bad", use: "4,206", fail: "15", now: "0.21초", base: "0.07초" },
    { n: "장소 상세 보기", s: "ok", use: "812", fail: "0", now: "0.08초", base: "0.07초" },
    { n: "로그인", s: "ok", use: "214", fail: "0", now: "0.12초", base: "0.11초" },
    { n: "북마크 추가", s: "ok", use: "93", fail: "0", now: "0.09초", base: "0.09초" },
    { n: "여행 만들기", s: "wait", use: "0", fail: "0", now: "기록 없음", base: "알아가는 중" },
  ];
  const issues = features.slice(0, 3);
  const quiet = [2, 1, 3, 2, 2, 1, 2, 3, 2, 2, 1, 2, 2, 3, 2, 1, 2, 2, 3, 2];
  const series = {
    req: quiet.concat([540, 1680, 1940, 2040, 1990, 2060, 2010, 2050, 1980, 1830]),
    fail: quiet.map(() => 0).concat([0, 2, 6, 7, 6, 7, 6, 7, 6, 6]),
    sec: [.06, .05, .06, .06, .07, .06, .05, .06, .06, .06, .07, .06, .06, .05, .06, .06, .06, .07, .06, .06, .09, .16, .19, .21, .2, .22, .19, .2, .21, .19],
    cpu: [8, 6, 9, 7, 8, 6, 7, 10, 8, 7, 6, 8, 9, 7, 8, 6, 7, 9, 8, 12, 71, 98, 100, 100, 100, 100, 100, 100, 100, 100],
    flight: quiet.map((v) => (v > 2 ? 2 : 1)).concat([4, 8, 9, 10, 9, 9, 10, 9, 9, 8]),
    steal: [1, 0, 1, 1, 0, 1, 1, 2, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 2, 38, 69, 76, 75, 74, 76, 73, 75, 76, 74],
  };

  /* ---------- 그래프 ---------- */
  function draw(el) {
    const kind = el.dataset.chart, w = el.clientWidth, h = +el.dataset.h || 220;
    if (!w) return;
    const L = 46, R = 8, T = 22, B = 24, pw = w - L - R, ph = h - T - B, n = 30;
    const conf = {
      req: { max: 2400, ticks: [0, 800, 1600, 2400], fmt: (v) => v.toLocaleString("ko-KR") },
      sec: { max: 0.24, ticks: [0, 0.08, 0.16, 0.24], fmt: (v) => v.toFixed(2) + "초" },
      cpu: { max: 100, ticks: [0, 50, 100], fmt: (v) => v + "%" },
      flight: { max: 12, ticks: [0, 4, 8, 12], fmt: (v) => v + "건" },
    }[kind];
    const y = (v) => T + ph - (v / conf.max) * ph, x = (i) => L + (pw * (i + .5)) / n;
    let s = "";
    const zx = L + (pw * 22) / n;
    s += `<rect x="${zx}" y="${T}" width="${L + pw - zx}" height="${ph}" fill="var(--sp-bad-soft)"/>`;
    for (const t of conf.ticks) {
      s += `<line x1="${L}" x2="${L + pw}" y1="${y(t)}" y2="${y(t)}" stroke="var(--sp-line)" stroke-dasharray="${t ? "2 4" : "0"}"/>`;
      s += `<text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${conf.fmt(t)}</text>`;
    }
    s += `<line x1="${zx}" x2="${zx}" y1="${T - 4}" y2="${T + ph}" stroke="var(--sp-bad-ink)" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    s += `<text class="flag" x="${zx - 6}" y="${T - 8}" text-anchor="end">10:54 문제 감지</text>`;
    [[0, "10:32"], [10, "10:42"], [20, "10:52"], [29, "11:01"]].forEach(([i, t]) => {
      s += `<text x="${x(i)}" y="${h - 6}" text-anchor="${i === 29 ? "end" : i ? "middle" : "start"}">${t}</text>`;
    });
    const line = (d, color, dash) =>
      `<polyline fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" ${dash ? 'stroke-dasharray="6 5"' : ""} points="${d.map((v, i) => x(i) + "," + y(v)).join(" ")}"/>`;
    if (kind === "req") {
      // 영역 그래프(사용) + 바닥의 실패 막대
      const pts = series.req.map((v, i) => x(i) + "," + y(v)).join(" "), base = T + ph;
      s += `<polygon points="${x(0)},${base} ${pts} ${x(n - 1)},${base}" fill="var(--sp-chart)" opacity=".2"/>`;
      s += line(series.req, "var(--sp-chart)");
      const bw = Math.max(3, pw / n - 4);
      series.fail.forEach((f, i) => {
        if (f) s += `<rect x="${x(i) - bw / 2}" y="${base - 4 - f * 2}" width="${bw}" height="${4 + f * 2}" rx="2" fill="var(--sp-bad-ink)"/>`;
      });
    } else if (kind === "sec") {
      s += `<line x1="${L}" x2="${L + pw}" y1="${y(.06)}" y2="${y(.06)}" stroke="var(--sp-ink-2)" stroke-width="2" stroke-dasharray="6 5"/>`;
      s += line(series.sec, "var(--sp-ink)");
    } else if (kind === "flight") {
      s += line(series.flight, "var(--sp-ink)");
    } else {
      s += line(series.steal, "var(--sp-ink-2)", true) + line(series.cpu, "var(--sp-ink)");
    }
    el.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${el.dataset.label}">${s}</svg>`;
  }
  const chart = (kind, h, label) => `<div class="chart" data-chart="${kind}" data-h="${h}" data-label="${label}"></div>`;
  const charts = {
    req: (h = 240) => `<section class="card"><header><h2>사용과 실패 흐름</h2><span class="sub">최근 30분, 1분씩</span></header>
      <p class="say">10:52부터 사용이 갑자기 늘어 1분에 약 2,000건이에요. 평소에는 1분에 약 14건이에요.</p>
      ${chart("req", h, "최근 30분 사용과 실패. 10시 52분부터 1분에 약 2,000건으로 늘었어요.")}
      <div class="legend"><span><i></i>사용</span><span><i class="f"></i>실패(1분에 최대 7건)</span><span><i class="z"></i>문제가 열린 구간</span></div></section>`,
    byFeature: () => `<section class="card"><header><h2>기능별 사용</h2><span class="sub">오늘</span></header>
      <p class="say">위 세 기능에 사용의 94%가 몰렸어요.</p>
      <ol class="bars">${features.slice(0, 5).map((f) => `<li class="${f.s === "bad" ? "bad" : ""}"><span class="n">${f.s === "bad" ? ic("alert", 15, 2) : ""}${f.n}</span><span class="num">${f.use}건</span>
        <span class="track"><i style="width:${(+f.use.replace(",", "") / 7183) * 100}%"></i></span></li>`).join("")}</ol></section>`,
    sec: (h = 200) => `<section class="card"><header><h2>걸린 시간</h2><span class="sub">최근 30분</span></header>
      <p class="say">평소 0.06초에서 지금 약 0.19초로 3배쯤 느려요.</p>
      ${chart("sec", h, "걸린 시간. 평소 0.06초, 지금 약 0.19초.")}
      <div class="legend"><span><i class="l"></i>지금</span><span><i class="d"></i>평소 속도</span></div></section>`,
    cpu: (h = 200) => `<section class="card"><header><h2>서버 CPU</h2><span class="sub">최근 30분</span></header>
      <p class="say">CPU를 100% 다 쓰고 있어요. 그중 76%는 다른 곳에 밀려 기다린 시간이에요.</p>
      ${chart("cpu", h, "서버 CPU 100퍼센트, CPU 대기 76퍼센트.")}
      <div class="legend"><span><i class="l"></i>서버 CPU</span><span><i class="d"></i>CPU 대기(steal)</span></div></section>`,
  };

  /* ---------- 공통 조각 ---------- */
  const kpiData = [
    { k: "열린 문제", v: "3", u: "건", c: "과부하, 10:54부터", bad: 1, href: to("issues"), icon: "alert" },
    { k: "오늘 사용", v: "18,420", u: "건", c: "어제 같은 시각 126건", href: to("features"), icon: "users" },
    { k: "실패 비율", v: "0.3", u: "%", c: "18,420건 중 53건", href: to("features"), icon: "x" },
    { k: "걸린 시간", v: "0.19", u: "초", c: "평소 0.06초의 약 3배", bad: 1, href: to("features"), icon: "wait" },
    { k: "서버 CPU", v: "100", u: "%", c: "CPU 대기 76%", bad: 1, href: to("page", "server"), icon: "server" },
  ];
  const kpis = () => `<dl class="kpis">${kpiData.map((d) => `<a class="card kpi${d.bad ? " bad" : ""}" href="${d.href}">
      <dt>${d.k}</dt><span class="tile">${ic(d.icon, 20, 2)}</span><dd class="v num">${d.v}<small>${d.u}</small></dd><dd class="c">${d.c}</dd></a>`).join("")}</dl>`;
  const issueRows = () => issues.map((f) => `<a class="irow" href="${to("issue")}">${ic("alert", 20, 2)}
      <span><b>${f.n}가 느려졌어요</b><span class="sub">평소 ${f.base} → 지금 약 ${f.now}, 오늘 10:54부터</span></span><span class="go">${ic("go", 18)}</span></a>`.replace("목록가", "목록이"));
  const openIssues = (title = "열린 문제 3건") => `<section class="card"><header><h2>${title}</h2><a class="more" href="${to("issues")}">문제 전체 보기</a></header>
      <p class="say">세 건 모두 같은 원인이에요. 사용자가 갑자기 몰려 서버 CPU가 모자라요.</p>${issueRows().join("")}</section>`;
  const row = (f, cols, mode) => `<a class="trow ${cols}${f.s === "bad" ? " bad" : ""}" href="${to("page", "feature")}">
      <span class="name">${f.n}</span><span class="state">${st(f.s)}</span><span class="r num">${f.use}건</span>
      ${mode === "c" ? "" : `<span class="r num">${f.fail}건</span>`}
      ${mode === "all" ? `<span class="r num${f.s === "bad" ? " slower" : ""}">${f.now}</span><span class="r num">${f.base}</span>`
        : `<span class="r num"><span class="${f.s === "bad" ? "slower" : ""}">${f.now}</span>${f.s === "wait" ? "" : ` <span class="sub">평소 ${f.base}</span>`}</span>`}
      <span class="line2">사용 ${f.use}건, 실패 ${f.fail}건${f.s === "wait" ? "" : `, 지금 ${f.now} (평소 ${f.base})`}</span>
      <span class="go">${ic("go", 18)}</span></a>`;
  const thead = (cols, mode) => `<div class="trow h ${cols}"><span>기능</span><span>상태</span><span class="r">사용</span>${mode === "c" ? "" : `<span class="r">실패</span>`}
      ${mode === "all" ? `<span class="r">걸린 시간</span><span class="r">평소</span>` : `<span class="r">걸린 시간</span>`}<span></span></div>`;
  const topTable = () => `<section class="card"><header><h2>많이 쓰인 기능</h2><a class="more" href="${to("features")}">기능 7개 모두 보기</a></header>
      <p class="say">오늘 많이 쓰인 순서예요. 문제가 있는 기능이 맨 위에 와요.</p>
      <div class="table">${thead("cols-top")}${features.slice(0, 5).map((f) => row(f, "cols-top")).join("")}</div></section>`;
  const tools = () => `<div class="tools"><span class="seg"><span aria-pressed="true">오늘</span><span>7일</span></span>
      <span class="sub">11:02에 확인</span><button class="iconbtn not-phone" aria-label="지금 다시 확인">${ic("refresh", 18)}</button></div>`;
  const head = (title, crumb, withTools) => `<div class="head"><div><nav class="crumb" aria-label="현재 위치">${crumb.map((c) => c[1] ? `<a href="${c[1]}">${c[0]}</a>${ic("go", 12)}` : `<span>${c[0]}</span>`).join("")}</nav>
      <h1 tabindex="-1">${title}</h1></div>${withTools ? tools() : ""}</div>`;
  const root = [["내 앱", to("page", "apps")], ["트루바", to("overview")]];

  /* ---------- 화면 ---------- */
  const screens = {
    overview() {
      if (V === "c") return `${head("트루바", [["내 앱", to("page", "apps")], ["트루바"]], true)}
        <section class="hero" aria-label="쉽앤핑이 알려 드려요"><div><span class="hst">${ic("alert", 15, 2)}문제 있어요</span><span class="when">오늘 10:54부터</span>
          <h2>사용자가 갑자기 몰려서 서버가 버거워해요</h2>
          <p>장소 목록 보기, 북마크 목록, 여행 목록이 평소보다 3배쯤 느려요. 원인은 하나라서 한 번만 고치면 돼요.</p>
          <a class="hbtn" href="${to("issue")}">원인 보고 AI 요청문 복사</a></div>
          <div class="big" role="img" aria-label="열린 문제 3건"><b class="num">3<small>건</small></b><span>열린 문제</span></div></section>
        <dl class="card strip" style="padding:4px 0">${kpiData.slice(1).map((d) => `<div class="${d.bad ? "bad" : ""}"><dt>${d.k}</dt><dd class="v num">${d.v}${d.u}</dd><dd class="c">${d.c}</dd></div>`).join("")}</dl>
        ${openIssues("열린 문제 3건")}
        <nav class="jump" aria-label="더 자세히 보기">${[["list", "기능별 기록", "기능 7개의 사용과 속도", to("features")], ["server", "서버 상태", "CPU와 처리 중인 요청 그래프", to("page", "server")], ["bell", "알림 설정", "휴대폰 알림 켜짐", to("page", "alerts")]]
          .map((j) => `<a class="card" href="${j[3]}">${ic(j[0], 22)}<span><b>${j[1]}</b><span class="sub">${j[2]}</span></span><span class="go">${ic("go", 18)}</span></a>`).join("")}</nav>`;
      if (V === "b") return `${head("트루바 개요", root.slice(0, 1).concat([["트루바"]]), true)}${kpis()}
        <div class="grid g-3">${charts.req(200)}${charts.sec(200)}${charts.cpu(200)}</div>
        <div class="grid g-12">${openIssues()}${topTable()}</div>`;
      return `${head("트루바 개요", root.slice(0, 1).concat([["트루바"]]), true)}${kpis()}
        <div class="grid g-21">${charts.req(250)}${charts.byFeature()}</div>
        <div class="grid g-21">${topTable()}${openIssues()}</div>`;
    },
    issues() {
      return `${head("문제", root.concat([["문제"]]))}
        <div class="chips"><span class="chip" aria-pressed="true">열린 문제 3</span><span class="chip">해결됨 4</span><span class="chip">닫음 1</span></div>
        <section class="card"><p class="say">세 건 모두 같은 원인이에요. 하나를 열어 요청문을 복사하면 세 건을 함께 고칠 수 있어요.</p>${issueRows().join("")}</section>`;
    },
    issue() {
      const cause = `<section class="card cause"><div class="meta">${st("bad")}<span>오늘 10:54부터 8분째</span><span>확신 높음</span></div>
          <h2>사용자가 갑자기 몰려서 서버 CPU가 모자라요</h2>
          <p>평소보다 요청이 약 146배 늘었고, 지금 쓰는 무료 서버가 낼 수 있는 힘을 다 썼어요. 코드가 바뀌어서 생긴 문제는 아니에요.</p>
          <p>북마크 목록, 여행 목록도 같은 원인으로 느려졌어요. 한 번만 고치면 세 건이 함께 풀려요.</p></section>`;
      const proof = `<section class="card"><header><h2>이렇게 판단한 근거</h2><span class="sub">문제를 감지한 10:54 기준</span></header>
          <dl class="proof" style="margin:12px 0 16px">
            <div><dt>요청량</dt><dd class="v num">146배</dd><dd class="c">1분에 14건 → 2,000건</dd></div>
            <div><dt>서버 CPU</dt><dd class="v num">100%</dd><dd class="c">더 쓸 힘이 없어요</dd></div>
            <div><dt>CPU 대기(steal)</dt><dd class="v num">76%</dd><dd class="c">다른 곳에 밀려 기다린 시간</dd></div>
            <div><dt>처리 전 대기</dt><dd class="v num">54%</dd><dd class="c">요청이 줄 서서 기다린 비중</dd></div></dl>
          ${V === "c" ? `<a class="more" href="${to("page", "server")}">서버 상태 그래프 보기</a>` : `<div class="grid g-2">
            <div><h3 class="sub" style="margin-bottom:4px">사용과 실패</h3>${chart("req", 180, "사용과 실패 흐름")}</div>
            <div><h3 class="sub" style="margin-bottom:4px">서버 CPU와 CPU 대기</h3>${chart("cpu", 180, "서버 CPU와 CPU 대기")}</div></div>`}</section>`;
      const prompt = `<section class="card"><header><h2>코딩 AI에 맡기기</h2></header>
          <p class="say">아래 요청문을 복사해 쓰고 있는 코딩 AI 대화창에 붙여 넣으세요. 원인과 근거가 함께 들어가요.</p>
          <div class="copyrow"><button class="btn wide-phone">${ic("copy", 18, 2)}AI 조사 요청문 복사</button><span class="sub">세 건을 한 번에 다뤄요</span></div>
          <ul class="safe"><li>${ic("check", 15, 2.4)}요청문에는 비밀 키가 들어가지 않아요</li><li>${ic("check", 15, 2.4)}이메일, 전화번호 같은 개인정보는 가린 뒤 복사돼요</li><li>${ic("check", 15, 2.4)}코딩 AI가 바꾼 코드는 배포 전에 한 번 확인해 주세요</li></ul>
          <details class="more-info" open><summary>보낼 내용 미리 보기</summary><pre class="pre" tabindex="0">판단: 요청량 급증/서버 CPU 부족에 따른 과부하 (확신 높음)
- 장소 목록 보기, 북마크 목록, 여행 목록이 10:54에 함께 느려짐. 같은 원인이라 기능별로 따로 고칠 필요 없음.
- 요청량: 평소 분당 약 14건 → 사건 중 분당 약 2,000건 (약 146배)
- 서버 CPU 100%, CPU 대기(steal) 76%, 처리 전 대기 54%
- 사건 직전 코드 배포 없음 (버전 63de9fb, 11시간 전부터 같은 버전)

대응 선택지: 서버 CPU 늘리기, 요청 제한 켜기, 응답 캐시로 요청당 CPU 줄이기,
과부하 때 빠른 거절(503/429) 중 하나를 골라 같은 부하에서 확인해.</pre></details></section>`;
      const verify = `<section class="card"><header><h2>해결 확인</h2><span class="sub">1단계 진행 중</span></header>
          <ol class="steps" style="margin-top:12px"><li class="now"><span><b>요청문을 코딩 AI에 붙여 넣기</b><span class="sub">지금 할 일이에요</span></span></li>
          <li><span><b>대응을 하나 골라 적용하기</b><span class="sub">서버 키우기, 요청 제한, 응답 캐시 중에서요</span></span></li>
          <li><span><b>쉽앤핑이 풀렸는지 확인</b><span class="sub">2분 연속으로 과부하가 풀리면 해결로 바꿔요</span>
            <span class="meter" role="img" aria-label="2분 중 0분 확인"><i></i></span><span class="sub">0 / 2분</span></span></li></ol></section>`;
      const flow = `<section class="card"><header><h2>지금까지 흐름</h2></header><ol class="tl" style="margin-top:12px">
          <li><time>10:52</time><span>요청이 갑자기 늘기 시작했어요</span></li><li><time>10:54</time><span>느려짐 문제 3건을 열었어요</span></li>
          <li><time>10:54</time><span>휴대폰 알림을 보냈어요</span></li></ol></section>`;
      const same = `<section class="card"><header><h2>같은 원인의 문제</h2></header>${issueRows().slice(1).join("")}</section>`;
      const end = `<div><details class="more-info"><summary>자세히</summary><p>GET /api/places<br>버전 63de9fb</p></details>
          <button class="btn text">문제 아님으로 닫기</button><p class="sub">닫으면 같은 문제는 24시간 동안 다시 열리지 않아요.</p></div>`;
      const h = head("장소 목록 보기가 느려졌어요", root.concat([["문제", to("issues")], ["장소 목록 보기"]]));
      if (V === "c") return `${h}${cause}${prompt}${verify}${proof}${same}${flow}${end}`;
      return `${h}<div class="grid g-side"><div class="stack">${cause}${prompt}${proof}</div><div class="stack">${verify}${same}${flow}${end}</div></div>`;
    },
    features() {
      const mode = V === "c" ? "c" : "all", cols = V === "c" ? "cols-c" : "cols-all";
      return `${head("기능", root.concat([["기능"]]), true)}
        <div class="chips"><span class="chip" aria-pressed="true">전체 7</span><span class="chip">문제 있어요 3</span><span class="chip">괜찮아요 3</span><span class="chip">사용을 기다려요 1</span></div>
        <section class="card"><p class="say">기능 7개예요. 문제가 있는 기능이 먼저, 그다음은 오늘 많이 쓰인 순서예요. 줄을 누르면 그 기능의 기록 화면으로 이동해요.</p>
        <div class="table">${thead(cols, mode)}${features.map((f) => row(f, cols, mode)).join("")}</div></section>
        <p class="sub"><a class="more" href="${to("page", "deep")}">깊게 볼 기능 추가</a></p>`;
    },
    page() {
      const pages = {
        apps: ["내 앱", ["등록한 앱 카드(이름, 상태, 열린 문제 수, 마지막 기록)", "앱 등록하기"], "내 앱"],
        feature: ["기능 상세", ["그 기능의 숫자 카드(사용, 실패, 걸린 시간, 평소 속도)", "사용 흐름과 걸린 시간 그래프", "최근 버전 비교 표", "느림 기준 바꾸기"], "기능"],
        server: ["서버 상태", ["서버 CPU, CPU 대기(steal), 메모리 숫자 카드", "CPU와 처리 중인 요청 그래프", "서버 기록이 없을 때는 추가 연결 요청문 안내"], "서버 상태"],
        probe: ["외부 확인", ["바깥에서 직접 불러 본 결과(성공, 시간 초과, 걸린 시간)", "확인 주소 추가와 소유 확인"], "외부 확인"],
        alerts: ["알림 설정", ["휴대폰 알림, 이메일, 슬랙을 각각 켜고 끄기", "시험 알림 보내기"], "알림 설정"],
        settings: ["앱 설정", ["앱 이름과 주소", "연결 키", "앱 삭제"], "앱 설정"],
        deep: ["깊게 볼 기능 추가", ["기능 이름, 시작과 성공 조건", "추가 연결 요청문 복사"], "기능"],
        account: ["내 계정", ["로그인 정보", "로그인한 기기", "회원 탈퇴"], "내 계정"],
        more: ["더보기", [], "더보기"],
      };
      const key = q.get("p") || "server", p = pages[key] || pages.server;
      const kcard = (k, v, c, bad, icon) => `<div class="card kpi${bad ? " bad" : ""}"><dt>${k}</dt><span class="tile">${ic(icon, 20, 2)}</span><dd class="v num">${v}</dd><dd class="c">${c}</dd></div>`;
      const sw = (on, label) => `<span class="sw" role="switch" aria-checked="${on}" aria-label="${label}" tabindex="0"><i></i></span>`;
      if (key === "feature") return `${head("장소 목록 보기", root.concat([["기능", to("features")], ["장소 목록 보기"]]), true)}
        <a class="card irow notice" href="${to("issue")}">${ic("alert", 20, 2)}<span><b>이 기능에 열린 문제가 있어요</b><span class="sub">사용자가 갑자기 몰려 서버 CPU가 모자라요. 오늘 10:54부터</span></span><span class="go">${ic("go", 18)}</span></a>
        <dl class="kpis k4">${kcard("오늘 사용", "7,183<small>건</small>", "어제 같은 시각 48건", 0, "users")}${kcard("실패", "21<small>건</small>", "7,183건 중 0.3%", 0, "x")}
          ${kcard("걸린 시간", "0.19<small>초</small>", "평소의 약 3배", 1, "wait")}${kcard("평소 속도", "0.06<small>초</small>", "대부분 0.11초 안에 끝나요", 0, "ok")}</dl>
        <div class="grid g-2">${charts.req(220)}${charts.sec(220)}</div>
        <div class="grid g-21"><section class="card"><header><h2>최근 버전 비교</h2><span class="sub">오늘</span></header>
            <p class="say">버전은 11시간 전부터 그대로예요. 새 버전 때문에 느려진 것이 아니에요.</p>
            <div class="table"><div class="trow h cols-ver"><span>버전</span><span class="r">사용</span><span class="r">실패 비율</span><span class="r">걸린 시간</span></div>
            <div class="trow cols-ver keep"><span class="name">63de9fb <span class="sub">지금 버전</span></span><span class="r num">7,183건</span><span class="r num">0.3%</span><span class="r num slower">0.19초</span></div>
            <div class="trow cols-ver keep"><span class="name">a41c2e0</span><span class="r num">1,204건</span><span class="r num">0%</span><span class="r num">0.06초</span></div></div></section>
          <section class="card"><header><h2>느림 기준</h2></header><p class="say">걸린 시간이 이 기준을 넘으면 느림으로 알려 드려요.</p>
            <div class="field"><label for="slow">느림 기준(초)</label><input id="slow" type="number" value="5" inputmode="decimal"></div>
            <button class="btn line wide" style="margin-top:12px">기준 저장</button>
            <details class="more-info"><summary>자세히</summary><p>GET /api/places</p></details></section></div>`;
      if (key === "server") return `${head("서버 상태", root.concat([["서버 상태"]]), true)}
        <dl class="kpis k4">${kcard("서버 CPU", "100<small>%</small>", "더 쓸 힘이 없어요", 1, "server")}${kcard("CPU 대기(steal)", "76<small>%</small>", "다른 곳에 밀려 기다린 시간", 1, "wait")}
          ${kcard("처리 중인 요청", "9<small>건</small>", "평소에는 1건", 1, "list")}${kcard("메모리", "62<small>%</small>", "여유가 있어요", 0, "ok")}</dl>
        <div class="grid g-21">${charts.cpu(250)}<section class="card"><header><h2>이 숫자는 이렇게 읽어요</h2></header>
            <dl class="gloss"><dt>서버 CPU</dt><dd>서버가 일하는 힘을 얼마나 쓰고 있는지예요. 100%면 더 빨리 처리할 수 없어요.</dd>
            <dt>CPU 대기(steal)</dt><dd>같은 기계를 나눠 쓰는 다른 서비스에 밀려 기다린 시간이에요. 무료 서버에서 높게 나와요.</dd>
            <dt>처리 중인 요청</dt><dd>아직 끝나지 않고 줄 서 있는 요청 수예요. 계속 늘면 사용자가 기다리게 돼요.</dd></dl></section></div>
        <div class="grid g-21"><section class="card"><header><h2>처리 중인 요청</h2><span class="sub">최근 30분</span></header>
            <p class="say">10:52부터 한 번에 9건쯤이 줄 서 있어요.</p>${chart("flight", 200, "처리 중인 요청. 평소 1건, 지금 9건.")}</section>
          <section class="card"><header><h2>서버 정보</h2><a class="more" href="${to("page", "settings")}">앱 설정에서 고치기</a></header>
            <dl class="kv"><div><dt>요금제</dt><dd>무료</dd></div><div><dt>CPU</dt><dd>1개를 나눠 써요</dd></div><div><dt>메모리</dt><dd>512MB</dd></div><div><dt>마지막 기록</dt><dd>11:01</dd></div></dl></section></div>`;
      if (key === "probe") return `${head("외부 확인", root.concat([["외부 확인"]]))}
        <p class="say" style="max-width:70ch">쉽앤핑이 바깥에서 1분마다 앱 주소를 직접 불러 봐요. 서버 안에서 잰 시간에는 안 보이는, 사용자가 실제로 기다린 시간을 알 수 있어요.</p>
        <section class="card"><header><h2>확인하는 주소 2개</h2><span class="sub">3개까지 등록할 수 있어요</span></header>
          <div class="table"><div class="trow h cols-probe"><span>주소</span><span>연결한 기능</span><span>상태</span><span class="r">바깥에서 잰 시간</span><span></span></div>
          <div class="trow cols-probe keep bad"><span class="name mono">https://trova.example/api/places</span><span>장소 목록 보기</span><span class="state"><span class="st bad">${ic("alert", 15, 2)}느려요</span></span>
            <span class="r num"><span class="slower">1.4초</span> <span class="sub">서버 안 0.19초</span></span><button class="btn text">삭제</button>
            <span class="line2">장소 목록 보기, 바깥에서 1.4초(서버 안 0.19초). 최근 5번 중 2번 시간 초과</span></div>
          <div class="trow cols-probe keep"><span class="name mono">https://trova.example/health</span><span>로그인</span><span class="state"><span class="st wait">${ic("wait", 15, 2)}소유 확인 중</span></span>
            <span class="r num sub">아직 없어요</span><button class="btn text">삭제</button>
            <span class="line2">로그인, 소유 확인을 기다리고 있어요</span></div></div>
          <p class="sub" style="margin-top:12px;max-width:70ch">소유 확인: 같은 주소의 /.well-known/ship-and-ping.txt 에 화면에 나온 확인 글자 한 줄을 올리면 다음 확인 때 통과돼요.</p></section>
        <section class="card narrow"><header><h2>주소 추가</h2></header>
          <div class="field"><label for="pf">연결할 기능</label><select id="pf"><option>북마크 목록</option></select></div>
          <div class="field"><label for="pu">확인할 주소</label><span class="help">https로 시작하는 주소를 적어 주세요. 10초 안에 응답해야 해요.</span><input id="pu" type="url" placeholder="https://"></div>
          <button class="btn" style="margin-top:16px">주소 추가</button></section>`;
      if (key === "alerts") return `${head("알림 설정", root.concat([["알림 설정"]]))}
        <div class="stack narrow">
        <section class="card setrow"><div><h2>휴대폰 알림</h2><p class="say">문제가 열리면 바로 알려 드려요. 지금 아이폰 1대가 받고 있어요.</p>
            <button class="btn line">시험 알림 보내기</button></div>${sw(true, "휴대폰 알림")}</section>
        <section class="card setrow"><div><h2>이메일</h2><p class="say">로그인한 메일(de***@example.com)로 보내요. 휴대폰 알림을 놓쳤을 때를 대비해요.</p></div>${sw(true, "이메일 알림")}</section>
        <section class="card setrow"><div><h2>슬랙</h2><p class="say">팀이 함께 볼 때 써요. 아직 연결하지 않았어요.</p><button class="btn line">슬랙 연결하기</button></div>${sw(false, "슬랙 알림")}</section>
        <section class="card"><header><h2>이럴 때 알려요</h2></header><ul class="todo-list"><li>문제가 새로 열렸을 때</li><li>열린 문제가 더 나빠졌을 때</li><li>문제가 해결됐을 때</li></ul></section></div>`;
      if (key === "settings") return `${head("앱 설정", root.concat([["앱 설정"]]))}
        <div class="stack narrow">
        <section class="card"><header><h2>앱 정보</h2></header>
          <div class="field"><label for="an">앱 이름</label><input id="an" value="트루바"></div>
          <div class="field"><label for="au">앱 주소 (선택)</label><input id="au" type="url" value="https://trova.example"></div>
          <button class="btn" style="margin-top:16px">바뀐 정보 저장</button></section>
        <section class="card"><header><h2>연결 키</h2><a class="more" href="#">연결 요청문 다시 보기</a></header>
          <dl class="kv"><div><dt>기록 보내는 키</dt><dd class="mono">sp_pub_3f9a…가림</dd></div><div><dt>서버 키</dt><dd class="mono">sp_srv_71c0…가림</dd></div></dl>
          <p class="sub" style="margin-top:8px">서버 키는 배포 설정의 환경변수에 직접 넣으세요. 코딩 AI 대화나 코드에 붙여 넣지 마세요.</p></section>
        <section class="card"><header><h2>기능 이름</h2><a class="more" href="${to("features")}">기능 목록 보기</a></header><p class="say" style="margin:0">주소로 잡힌 기능에 알아보기 쉬운 이름을 붙여요. 지금 7개에 이름이 있어요.</p></section>
        <section class="card danger"><header><h2>앱 삭제</h2></header><p class="say">앱과 모든 기록이 지워지고 되돌릴 수 없어요. 확인을 위해 앱 이름을 적어 주세요.</p>
          <div class="field"><label for="del">앱 이름 확인</label><input id="del" placeholder=""></div>
          <button class="btn danger" aria-disabled="true" style="margin-top:16px">이 앱 삭제</button></section></div>`;
      if (key === "more") return `${head("더보기", root.concat([["더보기"]]))}<section class="card"><nav class="nav" aria-label="더보기 메뉴">${menu.slice(3).concat(account).map(navLink).join("")}</nav></section>`;
      return `${head(p[0], root.concat([[p[0]]]))}<section class="card todo"><h2>이번 시안에서는 그리지 않은 화면이에요</h2>
        <p class="say">메뉴를 누르면 아래로 내려가지 않고 이렇게 별도 페이지로 이동해요. 이 페이지에 담을 내용은 아래와 같아요.</p><ul>${p[1].map((t) => `<li>${t}</li>`).join("")}</ul></section>`;
    },
  };

  /* ---------- 메뉴와 틀 ---------- */
  const pkey = q.get("p");
  const menu = [
    ["개요", "home", to("overview"), S === "overview"],
    ["문제", "alert", to("issues"), S === "issues" || S === "issue", 3],
    ["기능", "list", to("features"), S === "features" || pkey === "feature" || pkey === "deep"],
    ["서버 상태", "server", to("page", "server"), pkey === "server"],
    ["외부 확인", "globe", to("page", "probe"), pkey === "probe"],
    ["알림 설정", "bell", to("page", "alerts"), pkey === "alerts"],
    ["앱 설정", "gear", to("page", "settings"), pkey === "settings"],
  ];
  function navLink(m) {
    return `<a href="${m[2]}"${m[3] ? ' aria-current="page"' : ""}>${ic(m[1])}${m[0]}${m[4] ? `<span class="count">${m[4]}<span class="vh">건 열림</span></span>` : ""}</a>`;
  }
  const mark = `<img src="../brand/ship-and-ping-wordmark.png" alt="">`;
  const switcher = `<a class="switch" href="${to("page", "apps")}" aria-label="앱 바꾸기, 지금 트루바"><span class="dot"></span><span><b>트루바</b>${V === "a" ? `<span class="sub">문제 3건 열림</span>` : ""}</span>${ic("down", 16)}</a>`;
  const account = [["내 계정", "user", to("page", "account"), pkey === "account"], ["로그아웃", "out", "#", false]];

  const side = `<aside class="side"><a class="brand" href="${to("page", "apps")}">${mark}쉽앤핑</a>${switcher}
      <nav class="nav" aria-label="트루바 메뉴">${menu.slice(0, 5).map(navLink).join("")}<p class="nav-title">설정</p>${menu.slice(5).map(navLink).join("")}</nav>
      <nav class="nav foot" aria-label="계정">${account.map(navLink).join("")}</nav></aside>`;
  const topB = `<header class="top"><a class="brand" href="${to("page", "apps")}">${mark}<span class="vh">쉽앤핑</span></a>${switcher}
      <nav class="nav" aria-label="트루바 메뉴">${menu.map(navLink).join("")}</nav>
      <div class="right"><a class="iconbtn" href="${to("page", "account")}" aria-label="내 계정">${ic("user", 22)}</a></div></header>`;
  const topC = `<header class="top"><a class="brand" href="${to("page", "apps")}">${mark}<span class="vh">쉽앤핑</span></a>${switcher}
      <nav class="nav" aria-label="트루바 메뉴">${menu.slice(0, 3).map(navLink).join("")}</nav>
      <div class="right"><a class="iconbtn" href="${to("page", "more")}">${ic("menu", 20)}메뉴</a><a class="iconbtn" href="${to("page", "account")}" aria-label="내 계정">${ic("user", 22)}</a></div></header>`;

  const deep = S === "issue" || (S === "page" && ["feature", "deep"].includes(pkey));
  const backTo = S === "issue" ? ["문제", to("issues")] : ["기능", to("features")];
  const titles = { issues: "문제", features: "기능", issue: "문제 상세", page: "" };
  const statusbar = `<div class="statusbar" aria-hidden="true"><span>9:41</span><span><svg width="18" height="12" viewBox="0 0 18 12" fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.5" width="3" height="9.5" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13" fill="none" stroke="currentColor"><rect x=".5" y=".5" width="22" height="12" rx="3.5" opacity=".5"/><rect x="2" y="2" width="16" height="9" rx="2" fill="currentColor" stroke="none"/><path d="M25 4.5v4" stroke-width="2" stroke-linecap="round"/></svg></span></div>`;
  const menuOpen = q.get("menu") === "open";
  const phead = deep
    ? `<header class="phead back"><a class="iconbtn" href="${backTo[1]}" aria-label="${backTo[0]}(으)로 돌아가기">${ic("back", 22)}</a><h1>${titles[S] || "기능 상세"}</h1></header>`
    : `<header class="phead"><a class="appname" href="${to("page", "apps")}" aria-label="앱 바꾸기, 지금 트루바">${mark}트루바${ic("down", 16)}</a>
        ${V === "b" ? `<a class="iconbtn" href="?${menuOpen ? "" : "menu=open"}" aria-expanded="${menuOpen}" aria-label="메뉴">${ic("menu", 24)}</a>` : `<a class="iconbtn" href="${to("page", "account")}" aria-label="내 계정">${ic("user", 22)}</a>`}</header>`;
  const tabs = [menu[0], menu[1], menu[2], ["더보기", "more", to("page", "more"), S === "page" && !menu[2][3]]];
  const tabbar = V === "b" ? "" : `<nav class="tabbar" aria-label="아래 메뉴">${tabs.map(navLink).join("")}</nav>`;
  const sheet = V === "b" ? `<div class="sheet${menuOpen ? " open" : ""}"><nav class="nav" aria-label="메뉴">${menu.concat(account).map(navLink).join("")}</nav></div>` : "";

  document.body.className = (V === "b" ? "" : "has-tabs");
  document.body.innerHTML = `${statusbar}${phead}<div class="shell-${V}">${V === "a" ? side : V === "b" ? topB : topC}
      <main class="main"><div class="wrap">${screens[S]()}</div></main></div>${tabbar}${sheet}`;
  const all = () => document.querySelectorAll(".chart").forEach(draw);
  all();
  addEventListener("resize", all);
  if (document.fonts) document.fonts.ready.then(all);
})();
