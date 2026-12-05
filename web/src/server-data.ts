import type { SupabaseClient } from "@supabase/supabase-js";

export const serverMetrics = [
  ["process_cpu_pct","프로세스 CPU","%"], ["system_cpu_pct","서버 CPU","%"],
  ["steal_pct","CPU 대기 (steal)","%"], ["mem_used_pct","메모리 사용률","%"], ["process_mem_mb","앱 메모리","MB"],
  ["gc_pause_ms","GC 정지 시간","ms"], ["event_loop_lag_ms","이벤트 루프 지연","ms"],
  ["busy_threads","사용 중인 스레드","개"], ["db_pool_in_use","사용 중인 DB 연결","개"],
  ["db_pool_max","DB 연결 상한","개"],
] as const;
export type Peaks = Partial<Record<string, number>>;
export type ServerSlot = {slot: number; peaks: Peaks};
export type ServerContext = {since: string; until: string; peaks: Peaks | null};
export type AppProfile = Partial<Record<"language"|"framework"|"hosting"|"plan"|"cpu_cores"|"memory_gb"|"database"|"deploy"|"rollback"|"metrics", string | number>>
  & {services?: {feature:string; kind:string; name:string}[]};
/** T105: steady_heartbeat detects a stop from recent minute samples, without an earlier record at the same hour. */
export const silentReason = (basis?: string) => basis === "steady_heartbeat"
  ? "최근 계속 오던 서버 기록이 10분 이상 도착하지 않았어요."
  : "평소 기록이 오던 시간에 10분 이상 앱 기록이 도착하지 않았어요.";
export const formatMetric =(value:number,unit:string) => value.toLocaleString("ko-KR",{maximumFractionDigits:1}) + unit;

export function profileAccess(client: SupabaseClient) {
  return {
    async read(id:string):Promise<AppProfile|null> {
      const {data,error} = await client.from("app_profiles").select("profile").eq("app_id",id).maybeSingle();
      if (error) throw error;
      return data?.profile ?? null;
    },
    async remove(id:string) {
      const {error} = await client.from("app_profiles").delete().eq("app_id",id);
      if (error) throw error;
    },
  };
}
