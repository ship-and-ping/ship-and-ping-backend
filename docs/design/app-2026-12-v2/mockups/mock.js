/* T123 목업 공용 스크립트 — 화면을 그리는 데만 쓴다(앱 코드 아님).
   1) 아이콘 묶음을 넣는다(24 격자, 선 1.75 — 한 가지 굵기로 직접 그림)
   2) data-dark가 있는 휴대폰을 복제해 어두운 모드 화면을 만든다
   3) data-w360이 있는 휴대폰을 복제해 360px 화면을 만든다 */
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
    refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
    off: '<path d="M4 4l16 16"/><path d="M2.5 9a15 15 0 0 1 4.6-2.7M10.8 5.6A15 15 0 0 1 21.5 9M6 12.5a10 10 0 0 1 3.2-1.9M14.6 10.8A10 10 0 0 1 18 12.5M9.5 16a4 4 0 0 1 5 0"/>',
    msg: '<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/>',
    moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    inbox: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z"/><path d="M4 13.5h4.5l1 2h5l1-2H20"/>',
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    ext: '<path d="M14 4h6v6M20 4l-8 8M18 14v5H5V6h5"/>',
    pulse: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
    server: '<rect x="4" y="4.5" width="16" height="6" rx="1.5"/><rect x="4" y="13.5" width="16" height="6" rx="1.5"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z"/>',
    rocket: '<path d="M12 15.5 8.5 12c1-4 3.5-7 8.5-8 0 5-3 7.5-7 8.5"/><path d="M9.5 14.5 6 18M8.5 12H5.5l2-3h3M12 15.5v3l3-2v-3"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    shield: '<path d="M12 3.5 19 6v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    sig: '<path d="M5 19v-2M9.5 19v-5M14 19v-8M18.5 19V6"/>',
    wifi: '<path d="M2.5 9a15 15 0 0 1 19 0M6 12.5a10 10 0 0 1 12 0M9.5 16a4 4 0 0 1 5 0M12 19.5h.01"/>',
    batt: '<rect x="3" y="7" width="16" height="10" rx="2.5"/><path d="M21 10.5v3"/><rect x="5" y="9" width="10" height="6" rx="1" fill="currentColor" stroke="none"/>'
  };
  const ns = 'http://www.w3.org/2000/svg';
  const sprite = document.createElementNS(ns, 'svg');
  sprite.setAttribute('width', '0'); sprite.setAttribute('height', '0');
  sprite.style.position = 'absolute';
  sprite.innerHTML = Object.entries(P).map(([k, d]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${d}</symbol>`).join('');
  document.body.prepend(sprite);

  // <i data-i="bell" class="sm"></i> → <svg class="i sm"><use href="#i-bell"/></svg>
  function icons(root) {
    root.querySelectorAll('i[data-i]').forEach(el => {
      const s = document.createElementNS(ns, 'svg');
      s.setAttribute('class', ('i ' + el.className).trim());
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = `<use href="#i-${el.dataset.i}"/>`;
      el.replaceWith(s);
    });
  }
  // 상태 표시줄 — 시각·신호·와이파이·배터리
  function statusbars(root) {
    root.querySelectorAll('.sb:empty').forEach(el => {
      el.innerHTML = '<span class="num">9:41</span><span class="ic"><svg class="i"><use href="#i-sig"/></svg><svg class="i"><use href="#i-wifi"/></svg><svg class="i"><use href="#i-batt"/></svg></span>';
    });
  }
  icons(document); statusbars(document);

  document.querySelectorAll('.cell[data-dark], .cell[data-w360]').forEach(cell => {
    const after = [];
    if (cell.hasAttribute('data-dark')) {
      const d = cell.cloneNode(true);
      d.removeAttribute('data-dark'); d.removeAttribute('data-w360');
      d.querySelector('.scr').setAttribute('data-theme', 'dark');
      const cap = d.querySelector('.cap');
      if (cap) cap.innerHTML = '<b>어두운 모드</b> — ' + (cell.dataset.dark || '같은 화면');
      after.push(d);
    }
    if (cell.hasAttribute('data-w360')) {
      const n = cell.cloneNode(true);
      n.removeAttribute('data-dark'); n.removeAttribute('data-w360');
      n.querySelector('.phone').classList.add('w360');
      const cap = n.querySelector('.cap');
      if (cap) cap.innerHTML = '<b>360px 확인</b> — ' + (cell.dataset.w360 || '줄 바꿈·잘림 확인');
      after.push(n);
    }
    let ref = cell;
    after.forEach(n => { ref.after(n); ref = n; });
  });

  // 처음 화면이 보일 때 스크롤 위치(긴 화면의 아래쪽을 보여 줄 때)
  document.querySelectorAll('[data-scroll]').forEach(el => { el.scrollTop = +el.dataset.scroll; });
})();
