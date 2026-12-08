import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiUsage, GithubConnection } from "./github-api";

/**
 * AI 원인 보고서·보낸 내용·활동 기록 RPC(T111 마이그레이션 20261209000100_ai_stage_a.sql)와 화면용 정리.
 * AI가 쓴 글(summary·cause·why·next_check 등)은 믿지 않는 데이터다. 여기서는 문자열인지와 길이만 확인하고,
 * 화면은 일반 텍스트로만 그린다. 링크는 서버 값(job의 레포 이름, 보낸 파일 목록의 경로·ref)으로만 만든다.
 */

export type AiJobStatus = "queued" | "collecting" | "collected" | "calling" | "done" | "failed" | "skipped";
export interface AiEvidence { file: string; line_start: number | null; line_end: number | null; why: string }
export interface AiReportBody {
  summary: string; cause: string; evidence: AiEvidence[];
  confidence: "high" | "medium" | "low"; category: "fix" | "change";
  category_reason: string; next_check: string; model: string; created_at: string | null;
}
/** 보낸 파일 목록(ai_jobs.files)의 한 줄. 코드 내용은 없다. 모르는 칸은 비워 둔다. */
export interface AiSentFile {
  path: string; ref: string | null; sha: string | null; lines: string | null; bytes: number | null;
  redactions: number | null; reason: string | null; excluded: string | null;
}
export interface AiReportState {
  status: AiJobStatus; reason: string | null; repo: string | null; files: AiSentFile[];
  injection_suspected: boolean; created_at: string | null; called_at: string | null; finished_at: string | null;
  payload_expires_at: string | null; report: AiReportBody | null;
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

function lineRange(item: Record<string, unknown>): string | null {
  if (typeof item.lines === "string" && /^\d{1,6}(-\d{1,6})?$/.test(item.lines)) return item.lines;
  if (Array.isArray(item.lines) && item.lines.length === 2 && item.lines.every(n => int(n) != null)) return item.lines.join("-");
  const start = int(item.line_start), end = int(item.line_end);
  return start != null ? (end != null && end !== start ? start + "-" + end : String(start)) : null;
}

export function sentFiles(raw: unknown): AiSentFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).flatMap(entry => {
    const item = record(entry);
    const path = optText(item.path, 300);
    if (!path) return [];
    const excluded = item.excluded === true ? optText(item.excluded_reason) ?? "제외" : optText(item.excluded);
    return [{ path, ref: optText(item.ref, 100), sha: optText(item.sha ?? item.blob_sha, 64), lines: lineRange(item),
      bytes: int(item.bytes), redactions: int(item.redactions), reason: optText(item.reason, 40), excluded }];
  });
}

export function aiReportState(raw: unknown): AiReportState | null {
  const value = record(raw);
  if (!statuses.includes(value.status as AiJobStatus)) return null;
  const report = value.report == null ? null : record(value.report);
  return {
    status: value.status as AiJobStatus, reason: optText(value.reason, 40), repo: optText(value.repo, 200),
    files: sentFiles(value.files), injection_suspected: value.injection_suspected === true,
    created_at: optText(value.created_at, 40), called_at: optText(value.called_at, 40), finished_at: optText(value.finished_at, 40),
    payload_expires_at: optText(value.payload_expires_at, 40),
    report: report && {
      summary: text(report.summary, 120), cause: text(report.cause, 1500),
      evidence: (Array.isArray(report.evidence) ? report.evidence : []).slice(0, 20).flatMap(entry => {
        const item = record(entry), file = optText(item.file, 300);
        return file ? [{ file, line_start: int(item.line_start), line_end: int(item.line_end), why: text(item.why, 200) }] : [];
      }),
      confidence: report.confidence === "high" || report.confidence === "medium" ? report.confidence : "low",
      category: report.category === "fix" ? "fix" : "change",
      category_reason: text(report.category_reason, 300), next_check: text(report.next_check, 300),
      model: text(report.model, 80), created_at: optText(report.created_at, 40),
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
const safeRef = /^(?![./-])(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/;

/**
 * 근거 파일의 GitHub 주소. 근거(AI 글)의 파일 이름은 **보낸 파일 목록에 있을 때만** 쓰고, 레포 이름·경로·ref는
 * 서버가 저장한 값에서 가져온다. 모양이 맞지 않으면 링크를 만들지 않는다.
 */
export function evidenceLink(repo: string | null, files: AiSentFile[], evidence: AiEvidence): string | null {
  const sent = files.find(file => file.path === evidence.file && !file.excluded);
  if (!repo || !repoName.test(repo) || repo.split("/")[1].startsWith(".") || !sent) return null;
  const segments = sent.path.split("/");
  if (sent.path.startsWith("/") || segments.some(part => !part || part === "." || part === "..")) return null;
  const ref = sent.ref && safeRef.test(sent.ref) ? sent.ref : "HEAD";
  const start = evidence.line_start, end = evidence.line_end;
  const anchor = start ? "#L" + start + (end && end > start ? "-L" + end : "") : "";
  return "https://github.com/" + repo + "/blob/" + ref.split("/").map(encodeURIComponent).join("/") + "/" +
    segments.map(encodeURIComponent).join("/") + anchor;
}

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
