/* T124 목업 스크립트 — 화면을 그리는 데만 쓴다(앱 코드 아님).
   화면 3개(홈·문제 상세·내 앱)의 마크업은 여기 한 벌뿐이고, 테마는 .scr[data-app-theme]만 바꾼다.
   → "지금 시안 A"와 우주 시안이 같은 마크업 + 다른 --app-* 값이라는 것을 그대로 보여 준다.

   쓰는 법
   <div class="board" data-compare="night" data-screen="home"></div>   지금 A와 시안을 나란히
   <div class="board" data-compare="dream" data-screen="home" data-dark></div>  어두운 모드도
   <div class="board" data-homes="a,night,holo,dream"></div>            홈만 나란히
   <table data-tokens="night"></table>                                  토큰 값 표(계산된 값을 읽음) */
(function () {
  const P = {
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6"/>',
    chev: '<path d="m9.5 6 6 6-6 6"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    tri: '<path d="M12 4 21 19.5H3z"/><path d="M12 10v4.2M12 17v.01"/>',
    ok: '<circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.2 2.5 2.5 4.9-5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    more: '<circle cx="12" cy="5.5" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="12" cy="18.5" r=".9"/>',
    lens: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/><path d="M8 10.5h5M10.5 8v5"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    sig: '<path d="M5 19v-2M9.5 19v-5M14 19v-8M18.5 19V6"/>',
    wifi: '<path d="M2.5 9a15 15 0 0 1 19 0M6 12.5a10 10 0 0 1 12 0M9.5 16a4 4 0 0 1 5 0M12 19.5h.01"/>',
    batt: '<rect x="3" y="7" width="16" height="10" rx="2.5"/><path d="M21 10.5v3"/><rect x="5" y="9" width="10" height="6" rx="1" fill="currentColor" stroke="none"/>'
  };
  const ns = 'http://www.w3.org/2000/svg';
  const sprite = document.createElementNS(ns, 'svg');
  sprite.setAttribute('width', '0'); sprite.setAttribute('height', '0'); sprite.setAttribute('aria-hidden', 'true');
  sprite.style.position = 'absolute';
  sprite.innerHTML = Object.entries(P).map(([k, d]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${d}</symbol>`).join('');
  document.body.prepend(sprite);
  const I = (k, c = '') => `<svg class="i ${c}" aria-hidden="true"><use href="#i-${k}"/></svg>`;

  const SHEEP = '../../../brand/sheep.svg';
  const mascot = `<span class="mascot" aria-hidden="true"><img src="${SHEEP}" alt=""><span class="helmet"></span></span>`;
  const sb = `<div class="sb"><span class="num">9:41</span><span class="ic">${I('sig')}${I('wifi')}${I('batt')}</span></div>`;
  const nav = cur => `<nav class="nav">${[['bell', '알림', '<span class="badge">2</span>'], ['grid', '내 앱', ''], ['gear', '설정', '']]
    .map(([ic, t, b], i) => `<a href="#"${i === cur ? ' aria-current="page"' : ''}><span class="pill">${I(ic)}</span>${t}${b}</a>`).join('')}</nav>`;

  const S = {
    home: () => `${sb}
  <div class="top"><h1>쉽앤핑</h1><button class="btn icon press" aria-label="계정">${I('user')}</button></div>
  <div class="body">
    <div class="sum"><p>앱 3개 중 1개</p><strong>트루바에 <em>문제 2개</em>가<br>열려 있어요</strong>${mascot}</div>
    <div class="sec"><h2>열린 문제</h2><a href="#">모두 보기</a></div>
    <div class="list">
      <a class="row press" href="#"><span class="lead bad">${I('tri')}</span><span class="tx"><b>장소 목록 보기가 느려졌어요</b><span>트루바 · 평소의 3배 · 12분째</span></span><span class="trail">${I('chev', 'sm')}</span></a>
      <a class="row press" href="#"><span class="lead bad">${I('tri')}</span><span class="tx"><b>로그인 실패가 늘었어요</b><span>트루바 · 40건 중 9건 실패 · 34분째</span></span><span class="trail">${I('chev', 'sm')}</span></a>
    </div>
    <div class="sec"><h2>내 앱</h2><a href="#">앱 등록</a></div>
    <div class="list">
      <a class="row one press" href="#"><span class="lead bad">${I('tri', 'sm')}</span><span class="tx"><b>트루바</b></span><span class="trail bad">문제 2</span></a>
      <a class="row one press" href="#"><span class="lead ok">${I('ok', 'sm')}</span><span class="tx"><b>독서노트</b></span><span class="trail ok">괜찮아요</span></a>
      <a class="row one press" href="#"><span class="lead wait">${I('clock', 'sm')}</span><span class="tx"><b>우리동네 장터</b></span><span class="trail wait">기록을 기다려요</span></a>
    </div>
    <div class="sec"><h2>최근 해결</h2></div>
    <div class="list" style="margin-bottom:20px">
      <a class="row press" href="#"><span class="lead ok">${I('ok')}</span><span class="tx"><b>결제 결과 확인이 실패했어요</b><span>독서노트 · 어제 오후 6:40 해결됐어요</span></span></a>
    </div>
  </div>
  ${nav(0)}<div class="gb"></div>`,

    detail: () => `${sb}
  <div class="top sub"><button class="btn icon press" aria-label="뒤로">${I('back')}</button><h1>트루바</h1><button class="btn icon press" aria-label="더 보기">${I('more')}</button></div>
  <div class="body">
    <div class="dhead">
      <div class="meta"><span class="live">${I('tri', 'xs')}진행 중</span><span class="num">12분째 · 오후 6:02부터</span></div>
      <h2>장소 목록 보기가<br>느려졌어요</h2>
      <div class="cmp"><div><small>평소</small><b class="num">1.1초</b></div><div><small>최근 30분 · 24건</small><b class="num now">3.4초</b></div></div>
      <ol class="steps" aria-label="해결까지 5단계 중 3단계"><li class="done">찾음${I('check')}</li><li class="done">원인${I('check')}</li><li class="now" aria-current="step">요청문</li><li>배포</li><li>확인</li></ol>
      <p class="stepnote">지금 할 일 · <b>요청문을 복사해 코딩 AI에 맡기기</b></p>
    </div>
    <div class="card">
      <h3>${I('lens', 'sm')}AI가 찾은 원인</h3>
      <p>배포 <span class="mono">63de9fb</span>에서 장소마다 지도 정보를 따로 불러오도록 바뀌었어요. 사용이 몰리면 서버 CPU가 100%에 닿아 요청이 줄을 서요.</p>
      <p class="muted" style="font-size:var(--app-t7)">확신 높음 · 근거 2개</p>
      <div class="ev"><div class="mono">src/routes/places.ts 31–44줄</div><div style="font-size:var(--app-t7)" class="muted">반복문 안에서 지도 정보를 조회해요</div></div>
    </div>
    <div class="card">
      <h3>코딩 AI에 맡기기</h3>
      <p>아래 단추로 요청문을 복사해 코딩 AI에 붙여 넣으세요. 비밀 키는 들어가지 않고, 이메일·전화번호는 가린 뒤 복사돼요.</p>
    </div>
    <div style="height:12px"></div>
  </div>
  <div class="actbar"><button class="btn press">${I('copy', 'sm')}AI에 보낼 요청문 복사</button><button class="btn icon tonal press" aria-label="더 보기">${I('more')}</button></div>
  <div class="gb"></div>`,

    apps: () => `${sb}
  <div class="top"><h1>내 앱</h1><button class="btn icon press" aria-label="앱 등록">${I('plus')}</button></div>
  <div class="body">
    <div class="sec"><h2>앱 3개</h2></div>
    <div class="list">
      <a class="appcard press" href="#"><span class="planet" aria-hidden="true">트</span><span class="tx"><b>트루바</b><span>기능 14개 · 마지막 기록 1분 전</span><span class="st bad">${I('tri')}문제 2개</span></span><span class="trail">${I('chev', 'sm')}</span></a>
      <a class="appcard press" href="#"><span class="planet p2" aria-hidden="true">독</span><span class="tx"><b>독서노트</b><span>기능 9개 · 마지막 기록 4분 전</span><span class="st ok">${I('ok')}괜찮아요</span></span><span class="trail">${I('chev', 'sm')}</span></a>
      <a class="appcard press" href="#"><span class="planet p3" aria-hidden="true">우</span><span class="tx"><b>우리동네 장터</b><span>연결 코드를 넣고 첫 기록을 기다리는 중</span><span class="st wait">${I('clock')}기록을 기다려요</span></span><span class="trail">${I('chev', 'sm')}</span></a>
    </div>
    <div class="sec"><h2>도움말</h2></div>
    <div class="card" style="margin-top:0"><p style="margin:0">앱을 더 연결하려면 연결 코드를 앱에 넣으세요. 기록이 오면 여기 상태가 바뀌어요.</p></div>
    <div class="fab-add"><button class="btn tonal press">${I('plus', 'sm')}앱 등록</button></div>
  </div>
  ${nav(1)}<div class="gb"></div>`
  };

  const NAME = { a: '지금 시안 A', night: '① 깊은 밤하늘', holo: '② 공상과학 홀로그램', dream: '③ 몽환 파스텔 우주' };
  const SCREEN = { home: '홈(알림 탭)', detail: '문제 상세(5단계 막대)', apps: '내 앱' };
  const CAP = {
    a: { home: '비교 기준. T123 시안 A 그대로(밝은).', detail: '퍼플 머리에 평소/지금, 5단계 막대, 원인 카드, 아래 조치 막대.', apps: '앱마다 상태 표시(색 + 아이콘 + 글자).' },
    night: { home: '퍼플 제목 줄 → 남색 밤하늘로 번짐. 별은 바탕에 아주 작게, 머리 띠의 별 3개만 7초에 한 번 천천히 밝아짐(동작 줄이기면 멈춤). 양 뿔 끝에 작은 별.', detail: '면은 불투명 남색이라 원인 문장이 별 위에 직접 놓이지 않는다. 지금 단계는 산호 반 칸 + 굵은 글자.', apps: '앱 머리글자를 라벤더 구슬(행성)로. 상태는 옅은 바탕 + 아이콘 + 글자 그대로.' },
    holo: { home: '검은 남색 + 24px 격자 빛, 유리 카드(흐림 14px), 아이콘 빛 번짐, 양은 투사 받침 + 주사선. 상태 표시줄을 제목 줄 색으로 바꿔야 함(재업로드).', detail: '숫자는 고정폭 글꼴 + 빛, 카드 모서리 꺾쇠. 5단계 막대는 각진 3px 빛 줄.', apps: '앱 머리글자를 빛나는 테두리 칸으로. 흐림이 버거운 기기는 투명도 줄이기 설정에서 불투명 대체값.' },
    dream: { home: '오로라 바탕(분홍·민트·하늘)에 반투명 흰 카드, 머리 띠 아래가 둥근 곡선. 양은 우주 헬멧을 쓰고 안테나 끝에 민트 빛. 열릴 때 한 번 4px 떠오름.', detail: '퍼플 머리는 그대로(상태 표시줄 이어짐), 막대는 6px 둥근 알약. 카드 모서리 24.', apps: '앱이 고리 달린 파스텔 행성. 상태 색은 웹 밝은 모드 값 그대로라 대비가 같다.' }
  };

  function phone(theme, screen, dark) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    const label = theme === 'a' ? '<span class="tag now">지금</span>' : '<span class="tag">시안</span>';
    cell.innerHTML = `<div class="phone"><div class="scr" data-app-theme="${theme}"${dark ? ' data-theme="dark"' : ''}>${S[screen]()}</div></div>
      <p class="cap">${label}<b>${NAME[theme]}${dark ? ' · 어두운' : ''} — ${SCREEN[screen]}</b><br>${dark ? '기기 설정이 어두울 때. 오로라는 18% 이하로 낮추고 면은 흰색 7% 유리.' : CAP[theme][screen]}</p>`;
    return cell;
  }

  document.querySelectorAll('[data-compare]').forEach(b => {
    const t = b.dataset.compare, s = b.dataset.screen;
    b.append(phone('a', s), phone(t, s));
    if (b.hasAttribute('data-dark')) b.append(phone(t, s, true));
  });
  document.querySelectorAll('[data-homes]').forEach(b => {
    const s = b.dataset.screen || 'home';
    b.dataset.homes.split(',').forEach(t => b.append(phone(t, s)));
  });

  // 토큰 표 — 실제 계산된 값을 읽어 적는다(문서와 CSS가 어긋나지 않게)
  const TOK = [
    ['--app-bg', '바탕'], ['--app-surface', '면(카드·목록)'], ['--app-surface-2', '면 2(근거 상자)'],
    ['--app-ink', '글자'], ['--app-ink-2', '보조 글자'], ['--app-line-strong', '진한 선(3:1)'],
    ['--app-accent', '강조(기본 단추·지금 단계)'], ['--app-on-accent', '강조 위 글자'],
    ['--app-hero', '제목 줄·머리 띠'], ['--app-bad', '문제(머리 띠 위)'], ['--app-bad-ink', '문제(면 위 글자)'], ['--app-bad-soft', '문제 옅은 바탕'],
    ['--app-ok', '괜찮음(머리 띠 위)'], ['--app-ok-ink', '괜찮음(면 위 글자)'], ['--app-ok-soft', '괜찮음 옅은 바탕'],
    ['--app-wait-ink', '기록을 기다려요(경고 자리)'], ['--app-wait-soft', '기다려요 옅은 바탕'],
    ['--app-surface-blur', '면 뒤 흐림'], ['--app-radius', '모서리'], ['--app-icon-stroke', '아이콘 선 굵기'],
    ['--app-statusbar', '상태 표시줄'], ['--app-sysnav', '아래 제스처 띠'], ['--app-splash', '스플래시 바탕']
  ];
  document.querySelectorAll('table[data-tokens]').forEach(tb => {
    const themes = tb.dataset.tokens.split(',');
    const probes = themes.map(t => {
      const [name, dark] = t.split(':');
      const p = document.createElement('div');
      p.dataset.appTheme = name; if (dark) p.dataset.theme = 'dark';
      p.style.display = 'none'; document.body.append(p);
      return p;
    });
    const head = themes.map(t => `<th>${NAME[t.split(':')[0]]}${t.includes(':dark') ? ' 어두운' : ''}</th>`).join('');
    tb.innerHTML = `<tr><th>토큰</th><th>역할</th>${head}</tr>` + TOK.map(([v, role]) => {
      const cells = probes.map((p, i) => {
        const val = getComputedStyle(p).getPropertyValue(v).trim();
        const base = getComputedStyle(probes[0]).getPropertyValue(v).trim();
        const isColor = /^#|^rgba?\(/.test(val);
        const changed = i > 0 && val !== base;
        return `<td>${isColor ? `<span class="sw-chip" style="background:${val}"></span>` : ''}<code>${val}</code>${changed && /statusbar|sysnav|splash/.test(v) ? ' <b>재업로드</b>' : ''}</td>`;
      }).join('');
      return `<tr><td><code>${v}</code></td><td>${role}</td>${cells}</tr>`;
    }).join('');
  });
})();
