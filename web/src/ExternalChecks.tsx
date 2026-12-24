import { useEffect, useState } from "react";
import type { ExternalProbe, Gateway } from "./data";
import type { DeepFeature } from "./deep";

export function ExternalChecks({ app, api, probes }: {
  app: string; api: Gateway; probes: NonNullable<Gateway["probes"]>;
}) {
  const [rows,setRows] = useState<ExternalProbe[]>([]);
  const [features,setFeatures] = useState<DeepFeature[]>([]);
  const [feature,setFeature] = useState("");
  const [url,setUrl] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [refresh,setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([probes.list(app),api.deepFeatures(app)]).then(([checks,choices]) => {
      if (active) { setRows(checks); setFeatures(choices); setError(""); }
    }).catch(() => { if (active) setError("외부 확인 목록을 불러오지 못했어요."); });
    return () => { active = false; };
  },[app,api,probes,refresh]);
  async function change(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      setRows(await probes.list(app));
      setError("");
    } catch { setError("변경을 저장하지 못했어요. 주소와 연결 상태를 확인해 주세요."); }
    finally { setBusy(false); }
  }
  return <section className="panel">
    <h2>바깥에서 확인</h2>
    <p>깊게 추적하는 기능에 HTTPS GET 주소를 최대 3개 연결해요. 응답 기한은 10초예요.</p>
    {error && <p role="alert">{error}</p>}
    {rows.map(row => <div className="external-check" key={row.id}>
      <strong>{features.find(f=>f.id===row.feature_id)?.name}</strong> <code>{row.url}</code>
      {row.disabled ? <p>소유 확인이 중단되어 이 주소를 점검하지 않아요. 다시 확인하려면 주소를 삭제한 뒤 등록해 주세요.</p> : row.verified ? <p>소유 확인 완료</p> : <p>같은 호스트의 <code>/.well-known/ship-and-ping.txt</code>에 아래 토큰 한 줄을 배포해 주세요. 다음 점검에서 확인해요.<br/><code>{row.token}</code></p>}
      <button type="button" className="secondary danger" disabled={busy} onClick={()=>change(()=>probes.remove(app,row.id))}>주소 삭제</button>
    </div>)}
    {/* 강조 단추는 '주소 추가' 하나. 삭제·새로고침은 보조 단추(T173) */}
    <button type="button" className="secondary" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>확인 상태 새로고침</button>
    {rows.length<3 && (features.length ? <form onSubmit={e=>{
      e.preventDefault();
      void change(async()=>{ await probes.add(app,feature,url.trim()); setUrl(""); });
    }}>
      <label>연결할 기능<select required value={feature} onChange={e=>setFeature(e.target.value)}>
        <option value="">기능 선택</option>
        {features.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <label>HTTPS 확인 주소<input type="url" required maxLength={256} placeholder="https://example.org/health" value={url} onChange={e=>setUrl(e.target.value)}/></label>
      <button disabled={busy}>주소 추가</button>
    </form> : <p>먼저 깊게 추적할 기능을 등록해 주세요.</p>)}
  </section>;
}
