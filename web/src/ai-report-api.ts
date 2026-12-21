import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiUsage, GithubConnection } from "./github-api";

/**
 * AI 원인 보고서·보낸 내용·활동 기록 RPC(T111 마이그레이션 20261209000100_ai_stage_a.sql)와 화면용 정리.
 * AI가 쓴 글(summary·cause·why·next_check 등)은 믿지 않는 데이터다. 여기서는 문자열인지와 길이를 확인하고
 * 방향 제어 문자를 지우며(화면에서 한 번 더 지운다), 화면은 일반 텍스트로만 그린다.
 * 링크는 서버 값(job의 레포 이름, 보낸 파일 목록의 경로·커밋)으로만 만든다.
 */

export type AiJobStatus = "queued" | "collecting" | "collected" | "calling" | "done" | "failed" | "skipped";
/** 아직 끝나지 않은(조사 중) 상태. done·failed·skipped는 끝난 상태다. */
export const workingStatuses: readonly AiJobStatus[] = ["queued", "collecting", "collected", "calling"];
export interface AiEvidence { file: string; line_start: number | null; line_end: number | null; why: string }
export interface AiReportBody {
  summary: string; cause: string; evidence: AiEvidence[];
  confidence: "high" | "medium" | "low"; category: "fix" | "change" | "unknown";
  category_reason: string; next_check: string; model: string; created_at: string | null;
}
/**
 * 보낸 파일 목록(ai_jobs.files)의 한 줄. T112 Worker가 save_ai_collection에 넘기는 모양을 따른다:
 * 보낸 파일은 { path, ref: 커밋 SHA 또는 "default", blob: blob SHA, reason, ranges: [[시작, 끝], ...], bytes, redactions },
 * 보내지 않은 파일은 { path, excluded: 이유 코드 }, 수집 한계 알림은 { note: 코드 }(path 없음, sentNotes가 따로 모은다).
 * 코드 내용은 없다. 모르는 칸은 비워 둔다.
 */
export interface AiSentFile {
  path: string;
  /** 읽은 커밋 SHA(T112 sha()와 같은 7~40자 16진수). source가 "commit"일 때만 있다. */
  commit: string | null;
  /** 어디서 읽었나: 커밋(ref가 SHA), 기본 브랜치(ref "default"), 알 수 없음(그 밖의 ref·ref 없음 — 링크를 만들지 않는다). */
  source: "commit" | "default" | "unknown";
  blob: string | null;
  /** 보낸 줄 구간. 예: "12-40, 88-120" */
  lines: string | null;
  bytes: number | null; redactions: number | null; reason: string | null; excluded: string | null;
}
export interface AiReportState {
  status: AiJobStatus; reason: string | null; repo: string | null; files: AiSentFile[];
  /** 수집 한계 알림 코드(files[].note: compare_too_large, time_limit 등). */
  notes: string[];
  injection_suspected: boolean; created_at: string | null; called_at: string | null; finished_at: string | null;
  payload_expires_at: string | null; report: AiReportBody | null;
  /** AI 서비스의 일시적 실패 뒤 다시 부를 시각(T138). 그 시각을 기다리는 동안만 있다. */
  retry_at?: string | null;
  /** 같은 원인으로 묶인 문제 id(T131, 조사 기준인 맨 처음 문제가 앞)와 그 기준 문제의 기능 이름. */
  group_incidents?: string[]; group_lead_feature?: string | null;
}
export interface AiSentPayload {
  body: string; sha256: string; redactions: number; prompt_version: string | null;
  created_at: string | null; expires_at: string | null; files: AiSentFile[];
}
export interface AiActivityRow { id: number; at: string; action: string; detail: Record<string, unknown>; incident_id: string | null }

const statuses: AiJobStatus[] = ["queued", "collecting", "collected", "calling", "done", "failed", "skipped"];
const text = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";
const optText = (value: unknown, max = 200) => typeof value === "string" && value ? value.slice(0, max) : null;
const int = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** 커밋 SHA: T112 Worker의 sha()(worker/src/investigate/index.js)와 같게 7~40자, 대소문자 무관. */
const commitSha = /^[0-9a-f]{7,40}$/i;
/** blob SHA: T112가 ETag에서 40자만 꺼내 저장한다. */
const blobSha = /^[0-9a-f]{40}$/;

/** 글자 방향을 바꾸는 유니코드 제어 문자(LRE·RLO·LRI·PDI 등). 파일 이름·명령을 거꾸로 보이게 꾸미는 데 쓰인다. */
const bidiControls = /[؜‎‏‪-‮⁦-⁩]/g;
export const stripBidi = (value: string) => value.replace(bidiControls, "");
const aiText = (value: unknown, max: number) => stripBidi(text(value, max));

function lineRanges(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts = value.slice(0, 10).flatMap(range => {
    if (!Array.isArray(range) || range.length !== 2) return [];
    const [start, end] = range.map(int);
    if (start == null || end == null || start < 1 || end < start) return [];
    return [start === end ? String(start) : start + "-" + end];
  });
  return parts.length ? parts.join(", ") : null;
}

export function sentFiles(raw: unknown): AiSentFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).flatMap(entry => {
    const item = record(entry);
    const path = optText(item.path, 300);
    if (!path) return [];
    const ref = optText(item.ref, 100), blob = optText(item.blob, 64);
    const commit = ref && commitSha.test(ref) ? ref : null;
    return [{ path, commit, source: commit ? "commit" as const : ref === "default" ? "default" as const : "unknown" as const,
      blob: blob && blobSha.test(blob) ? blob : null,
      lines: lineRanges(item.ranges), bytes: int(item.bytes), redactions: int(item.redactions),
      reason: optText(item.reason, 40), excluded: optText(item.excluded, 40) }];
  });
}

/** files 안의 수집 한계 알림({ note: 코드 }). 같은 코드는 한 번만. */
export function sentNotes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const codes = raw.slice(0, 40).flatMap(entry => {
    const item = record(entry);
    const note = item.path == null ? optText(item.note, 40) : null;
    return note ? [note] : [];
  });
  return [...new Set(codes)];
}

export function aiReportState(raw: unknown): AiReportState | null {
  const value = record(raw);
  if (!statuses.includes(value.status as AiJobStatus)) return null;
  const report = value.report == null ? null : record(value.report);
  return {
    status: value.status as AiJobStatus, reason: optText(value.reason, 40), repo: optText(value.repo, 200),
    files: sentFiles(value.files), notes: sentNotes(value.files), injection_suspected: value.injection_suspected === true,
    created_at: optText(value.created_at, 40), called_at: optText(value.called_at, 40), finished_at: optText(value.finished_at, 40),
    payload_expires_at: optText(value.payload_expires_at, 40), retry_at: optText(value.retry_at, 40),
    group_incidents: (Array.isArray(value.group_incidents) ? value.group_incidents : []).slice(0, 50)
      .flatMap(id => typeof id === "string" && id.length <= 40 ? [id] : []),
    group_lead_feature: optText(value.group_lead_feature, 120),
    report: report && {
      summary: aiText(report.summary, 120), cause: aiText(report.cause, 1500),
      evidence: (Array.isArray(report.evidence) ? report.evidence : []).slice(0, 20).flatMap(entry => {
        const item = record(entry), file = optText(item.file, 300);
        return file ? [{ file, line_start: int(item.line_start), line_end: int(item.line_end), why: aiText(item.why, 200) }] : [];
      }),
      confidence: report.confidence === "high" || report.confidence === "medium" ? report.confidence : "low",
      // DB는 AI가 판단하지 못한 경우(unknown)도 명세대로 change로 저장하고 category_unsure를 켠다(T135).
      category: report.category === "fix" ? "fix" : report.category_unsure === true ? "unknown" : "change",
      category_reason: aiText(report.category_reason, 300), next_check: aiText(report.next_check, 300),
      model: aiText(report.model, 80), created_at: optText(report.created_at, 40),
    },
  };
}

export function aiSentPayload(raw: unknown): AiSentPayload | null {
  const value = record(raw);
  if (typeof value.body !== "string" || typeof value.sha256 !== "string") return null;
  return { body: value.body, sha256: value.sha256.slice(0, 64), redactions: int(value.redactions) ?? 0,
    prompt_version: optText(value.prompt_version, 40), created_at: optText(value.created_at, 40),
    expires_at: optText(value.expires_at, 40), files: sentFiles(value.files) };
}

const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * 근거 파일의 GitHub 주소. 근거(AI 글)의 파일 이름은 **보낸 파일 목록에 있을 때만** 쓰고, 레포 이름·경로·커밋은
 * 서버가 저장한 값에서 가져온다. 커밋에서 읽은 파일은 그 커밋으로, 기본 브랜치(ref "default")에서 읽은 파일은
 * HEAD(레포 기본 브랜치)로 잇는다. 읽은 버전을 알 수 없거나 모양이 맞지 않으면 링크를 만들지 않는다.
 */
export function evidenceLink(repo: string | null, files: AiSentFile[], evidence: AiEvidence): string | null {
  const sent = files.find(file => file.path === evidence.file && !file.excluded);
  if (!repo || !repoName.test(repo) || repo.split("/")[1].startsWith(".") || !sent) return null;
  const segments = sent.path.split("/");
  if (sent.path.startsWith("/") || segments.some(part => !part || part === "." || part === "..")) return null;
  const ref = sent.source === "commit" ? sent.commit : sent.source === "default" ? "HEAD" : null;
  if (!ref) return null;
  const start = evidence.line_start, end = evidence.line_end;
  const anchor = start ? "#L" + start + (end && end > start ? "-L" + end : "") : "";
  return "https://github.com/" + repo + "/blob/" + ref + "/" + segments.map(encodeURIComponent).join("/") + anchor;
}

/*
 * 화면(AiReport.tsx)과 MCP get_incident(worker/src/mcp.js)가 같은 문구를 쓴다(T156 수정1). React 없는 이 파일에 두어
 * Worker도 그대로 가져온다.
 */
/** 명령·주소처럼 보이는 줄에 붙이는 표시(ADR 7.3). */
export const aiCommandNotice = "AI가 쓴 명령이에요. 실행 전에 확인하세요.";
/** 조사 job에 injection_suspected가 켜졌을 때의 경고(ADR 7.2). */
export const aiInjectionWarning =
  "코드·기록 안에 AI에게 지시하는 듯한 문장이 있었어요. 보고서가 그 문장에 끌려갔을 수 있으니 더 꼼꼼히 확인해 주세요.";
/** 보고서 분류 이름. unknown은 DB의 category_unsure로 정한다(aiReportState). */
export const aiCategoryLabels = { fix: "코드 고장", change: "코드 고장 아님", unknown: "판단 어려움" } as const;

/** AI 글에서 따라 하면 위험할 수 있는 줄(셸 명령·주소). 화면에서 "실행 전에 확인" 표시를 붙인다(ADR 7.3). */
export function looksLikeCommand(line: string): boolean {
  return /^\s*(\$|>|#!)\s*\S/.test(line) ||
    /(^|[\s`'"(])(curl|wget|sudo|rm|chmod|chown|bash|sh|zsh|powershell|iex|npx|npm|pnpm|yarn|pip3?|git|docker|kubectl|ssh|scp|eval)\s+\S/.test(line) ||
    /[a-z][a-z0-9+.-]*:\/\/|www\.|\|\s*(sh|bash)\b/i.test(line);
}

export function aiReportApi(client: SupabaseClient) {
  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Error(name + " failed");
    return data;
  }
  return {
    report: async (incident: string) => aiReportState(await rpc("ai_report", { p_incident: incident })),
    payload: async (incident: string) => aiSentPayload(await rpc("ai_sent_payload", { p_incident: incident })),
    async activity(app: string, before?: string): Promise<AiActivityRow[]> {
      const rows = await rpc("ai_activity", { p_app: app, p_before: before ?? null });
      return (Array.isArray(rows) ? rows : []).flatMap(entry => {
        const row = record(entry);
        return typeof row.at === "string" && typeof row.action === "string"
          ? [{ id: Number(row.id), at: row.at, action: row.action, detail: record(row.detail), incident_id: optText(row.incident_id, 40) }] : [];
      });
    },
    connection: async (app: string) => await rpc("list_ai_repos", { p_app: app }) as GithubConnection,
    setEnabled: async (app: string, enabled: boolean) => { await rpc("set_ai_enabled", { p_app: app, p_enabled: enabled }); },
    usage: async () => await rpc("ai_usage", {}) as AiUsage,
  };
}
export type AiReportApi = ReturnType<typeof aiReportApi>;
