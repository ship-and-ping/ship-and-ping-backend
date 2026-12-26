import { useEffect, useId, useState } from "react";
import type { AlertSettings, Gateway, PushDevice } from "./data";
import { GroupList, GroupRow } from "./ui";
import { canInstall, configuredKey, deniedHelp, deviceType, fingerprint, install, notifyPushChange, PushCleanupError, requestPushPermission, standalone } from "./push";
import { registerBrowserPush } from "./enable-push";
import { useToast } from "./Toast";

type Props = { api: Gateway; app: string; settings: AlertSettings; reload(): void };
export function PushChannel({api, app, settings, reload}: Props) {
  const showToast = useToast();
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [endpoint, setEndpoint] = useState("");
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [browserHash, setBrowserHash] = useState<string | null>(null);
  const [installable, setInstallable] = useState(canInstall);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [retryCleanup, setRetryCleanup] = useState(false);
  const [version, setVersion] = useState(0);
  const switchId = useId();
  const type = deviceType();
  const ios = type === "iPhone" || type === "iPad";
  const home = standalone();
  const supported = "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
  const current = devices.find(d => d.endpoint === endpoint);
  const keyChanged = current && (!keyHash || current.vapid_fingerprint !== keyHash || (browserHash && browserHash !== keyHash));
  const stale = Boolean(endpoint) && (!current?.current_session || keyChanged);
  useEffect(() => {
    const update = () => setInstallable(canInstall());
    const updateDevices = () => setVersion(v => v + 1);
    const channel = window.BroadcastChannel ? new BroadcastChannel("push-device-change") : null;
    if (channel) channel.onmessage = updateDevices;
    window.addEventListener("push-install-change", update);
    window.addEventListener("push-device-change", updateDevices);
    return () => {
      channel?.close();
      window.removeEventListener("push-install-change", update);
      window.removeEventListener("push-device-change", updateDevices);
    };
  }, []);
  useEffect(() => {
    let active = true;
    fingerprint(configuredKey()?.buffer).then(hash => { if (active) setKeyHash(hash); }).catch(() => {});
    api.devices().then(list => { if (active) setDevices(list); }).catch(() => {
      if (active) setMessage("기기 목록을 불러오지 못했어요.");
    });
    if (supported) navigator.serviceWorker.getRegistration("/")
      .then(reg => reg?.pushManager.getSubscription())
      .then(async sub => {
        const hash = await fingerprint(sub?.options?.applicationServerKey);
        if (active) { setBrowserHash(hash); setEndpoint(sub?.endpoint ?? ""); }
      }).catch(() => {});
    return () => { active = false; };
  }, [api, supported, version]);
  async function act(action: () => Promise<void>) {
    setPending(true);
    setMessage("");
    setRetryCleanup(false);
    try { await action(); } catch (error) {
      if (error instanceof PushCleanupError) {
        setRetryCleanup(true);
        setMessage(error.message);
        return;
      }
      setMessage(error instanceof Error && ["푸시 발송 설정을 준비 중이에요.", deniedHelp(),
        "알림을 받으려면 허용을 눌러 주세요."].includes(error.message)
        ? error.message : "푸시 설정을 완료하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
    } finally { setPending(false); }
  }
  function refresh() {
    setVersion(v => v + 1);
    reload();
  }
  async function enable() {
    const bytes = await requestPushPermission();
    setEndpoint(await registerBrowserPush(api,app,bytes,current?.endpoint));
    showToast({ kind: "success", title: "이 기기에서 푸시를 받을 수 있어요." });
    refresh();
  }
  async function remove(device: PushDevice) {
    await api.removeDevice(device.id);
    refresh();
    if (device.endpoint === endpoint && supported) {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub?.endpoint === device.endpoint) {
        await sub.unsubscribe();
        notifyPushChange();
      }
    }
    showToast({ kind: "success", title: "알림 기기를 삭제했어요", detail: device.id === current?.id
      ? "이 기기에서 받던 모든 앱의 푸시가 꺼졌어요." : "삭제한 기기에서 받던 모든 앱의 푸시가 꺼졌어요." });
  }
  async function testPush(device: PushDevice) {
    if (await api.testPush(app, device.id)) {
      showToast({ kind: "success", title: "시험 푸시를 예약했어요", detail: "잠시 뒤 이 기기의 알림을 확인해 주세요." });
    } else setMessage("시험 푸시는 분당 한 번 보낼 수 있어요.");
  }
  // T184(시안 추천 B): 상태와 켜고 끄기는 묶음 목록 줄, 행동은 목록 아래 한 줄(왼쪽 정렬, 보조 단추).
  // 강조 단추는 화면에 하나(슬랙 시험 알림, T173)라 여기는 보조 단추만 둔다. 기기 삭제는 위험 글자 단추
  const state = stale ? "다시 켜기 필요" : settings.push && current ? "켜짐" : "홈 화면 앱";
  const hasAction = !(ios && !home) && ((!home && installable) || (supported && Notification.permission !== "denied") || retryCleanup);
  const action = !hasAction ? null : <>
    {!home && installable && <button className="secondary" disabled={pending} onClick={() => act(install)}>쉽앤핑 설치</button>}
    {supported && Notification.permission !== "denied" && (stale
      ? <button className="secondary" disabled={pending} onClick={() => act(enable)}>푸시 다시 켜기</button>
      : current && settings.push
        ? <button className="secondary" disabled={pending} onClick={() => act(() => testPush(current))}>시험 푸시 보내기</button>
        : <button className="secondary" disabled={pending} onClick={() => act(enable)}>푸시 켜기</button>)}
    {retryCleanup && <button className="secondary" disabled={pending} onClick={() => act(enable)}>다시 시도</button>}
  </>;
  return <section className="panel push-channel">
    <h2>앱 푸시</h2>
    <GroupList>
      <GroupRow label="이 기기" sub={type === "PC" ? "데스크톱 알림" : "홈 화면 알림"} value={state} />
      {devices.length > 0 && <GroupRow label="이 앱의 푸시 받기" sub="등록한 기기 모두" htmlFor={switchId}
        control={<input id={switchId} type="checkbox" role="switch" className="sp-switch" checked={settings.push} aria-checked={settings.push}
          disabled={pending} onChange={() => !pending && act(async () => {
            await api.pushEnabled(app,!settings.push);
            refresh();
          })} />} />}
    </GroupList>
    {ios && !home ? <>
      <p>iOS·iPadOS 16.4 이상에서 홈 화면에 추가한 쉽앤핑으로만 푸시를 받을 수 있어요.</p>
      <details className="sp-more"><summary>자세히</summary>
        <ol><li>Safari 공유 버튼을 누르세요.</li><li>홈 화면에 추가를 선택하세요.</li>
          <li>홈 화면의 쉽앤핑으로 열고 로그인하세요.</li><li>알림 설정에서 푸시 켜기를 누르세요.</li></ol>
      </details>
    </> : <>
      {!home && !installable && <p>브라우저 메뉴에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 선택하세요.</p>}
      {supported ? Notification.permission === "denied" ? <p>{deniedHelp()}</p>
        : stale ? <p>이 기기에서 다시 알림을 받으려면 푸시를 켜 주세요.</p>
        : current && settings.push ? <p>이 기기로 {type === "PC" ? "데스크톱" : "홈 화면"} 알림을 받아요.</p> : null
        : <p>이 브라우저에서는 푸시를 사용할 수 없어요.</p>}
    </>}
    {message && <p role="status">{message}</p>}
    {action && <div className="sp-form-actions">{action}</div>}
    {devices.length > 0 && <details className="sp-more"><summary>등록한 기기 {devices.length}대</summary>
      <GroupList footer="기기를 삭제하면 내 모든 앱의 푸시가 그 기기에서 꺼져요.">
        {devices.map(d => <GroupRow key={d.id} label={d.user_agent}
          sub={<>{new Date(d.created_at).toLocaleDateString("ko-KR")}{d.id === current?.id && " · 이 기기"}</>}
          control={<button className="sp-textbtn is-bad" disabled={pending} onClick={() => act(() => remove(d))}>기기 삭제</button>} />)}
      </GroupList>
    </details>}
  </section>;
}
