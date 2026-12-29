// V2-T8 offline page. When the connection comes back, reopen the address the user was opening, once.
// The page was served by sw.js as the answer to that very address, so reload() asks for it again.
// If the reopen fails and this page is shown again within 30 seconds, wait for the button instead of
// reloading in a loop. Only a time is stored; the address (which may carry a sign-in code) is not.
(() => {
  const key = "ship-ping-offline-reopen";
  const status = document.getElementById("offline-status");
  window.addEventListener("online", () => {
    let last = 0;
    try { last = Number(sessionStorage.getItem(key)) || 0; } catch { /* Storage may be blocked. */ }
    if (Date.now() - last < 30000) {
      status.textContent = "아직 열리지 않았어요. 다시 시도를 눌러 주세요.";
      return;
    }
    try { sessionStorage.setItem(key, String(Date.now())); } catch { /* Reopen once anyway. */ }
    status.textContent = "연결됐어요. 다시 여는 중이에요.";
    location.reload();
  });
})();
