use crate::ingest::mask;
use serde::Deserialize;
use serde_json::{Value, json};
mod josa;
mod push;

#[cfg(target_arch = "wasm32")]
mod delivery;
#[cfg(target_arch = "wasm32")]
pub use delivery::{deliver, post, setting, valid_hook};

#[derive(Deserialize)]
struct Notice {
    id: uuid::Uuid,
    claim_token: uuid::Uuid,
    app: uuid::Uuid,
    app_name: Option<String>,
    incident: Option<uuid::Uuid>,
    event: String,
    channel: String,
    kind: Option<String>,
    feature: Option<String>,
    #[serde(skip)]
    version_label: Option<String>,
    #[serde(default)]
    is_overflow: bool,
    metric: Value,
    hook: Option<String>,
    destination: Option<String>,
    secret_id: Option<uuid::Uuid>,
    email: Option<String>,
    digest: bool,
    /// T112: one-line AI report summary, only on `ai_report` rows (claim_notification_payloads).
    #[serde(default)]
    ai_summary: Option<String>,
}

/// ADR 2026-12-08-ai-agent-stage-a 2.4: the summary is AI-written text. Keep one line of at most
/// 120 characters, hide e-mail addresses, and turn every address shape (`scheme://…`, `www.…`,
/// `name.tld/…`) into `[주소 생략]` so an injected "get the patch: https://…" can never become a
/// tappable link in Slack or push. Slack control characters `<`, `>`, `&` are swapped for look-alikes.
/// T112 수정1: `memo.py`·`route.ts` 같은 파일 이름은 주소 모양이지만 보고서의 핵심이라 남긴다.
/// 남기는 조건은 모두 맞을 때만이다: 점이 하나(`이름.확장자`), 확장자가 아래 목록(최상위 도메인으로
/// 직접 등록할 수 없는 것만 — `.sh`·`.rs`·`.md`·`.io` 등은 넣지 않는다), 뒤가 없거나 `:줄`·`:줄-줄`뿐.
/// `evil.com.py`, `evil.py/x`, `host.ts:8080/x`는 그대로 `[주소 생략]`이 된다.
fn code_file_name(found: &str) -> bool {
    // 앞뒤를 공백으로 감싼 목록에서 " 확장자 "를 찾는다.
    const CODE_EXT: &str = " py ts tsx js jsx mjs cjs rb php java kt kts go swift vue svelte \
        sql json yaml yml toml css scss html dart cpp hpp scala ex exs lua gradle xml txt ";
    let cut = found.find(['/', ':', '?', '#']).unwrap_or(found.len());
    let (name, rest) = found.split_at(cut);
    let line_ref = match rest.strip_prefix(':') {
        Some(lines) => lines.split('-').count() <= 2 && lines.split('-').all(is_line_number),
        None => rest.is_empty(),
    };
    let mut labels = name.split('.');
    let (Some(_), Some(ext), None) = (labels.next(), labels.next(), labels.next()) else {
        return false;
    };
    let ext = format!(" {} ", ext.to_ascii_lowercase());
    line_ref && CODE_EXT.contains(&ext)
}

fn is_line_number(s: &str) -> bool {
    !s.is_empty() && s.len() <= 6 && s.bytes().all(|b| b.is_ascii_digit())
}

fn ai_summary(n: &Notice) -> Option<String> {
    use regex::Regex;
    use std::sync::LazyLock;
    static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*").unwrap()
    });
    static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)[a-z][a-z0-9+.-]*:/+\S*|\bwww\.\S*|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,23}\b(?:[/:?#]\S*)?",
        )
        .unwrap()
    });
    let raw: String = n
        .ai_summary
        .as_deref()?
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') {
                ' '
            } else {
                match c {
                    '<' => '‹',
                    '>' => '›',
                    '&' => '＆',
                    _ => c,
                }
            }
        })
        .collect();
    let raw = EMAIL.replace_all(&raw, "[가림]");
    let raw = ADDRESS.replace_all(&raw, |caps: &regex::Captures| {
        let found = &caps[0];
        if code_file_name(found) {
            found.to_string()
        } else {
            "[주소 생략]".to_string()
        }
    });
    let line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = line.chars();
    let mut text: String = chars.by_ref().take(120).collect();
    if chars.next().is_some() {
        text.push('…');
    }
    (!text.is_empty()).then_some(text)
}

fn ai_report_line(n: &Notice) -> String {
    ai_summary(n).unwrap_or_else(|| "쉽앤핑에서 보고서를 확인해 주세요.".into())
}

fn feature_name(n: &Notice) -> String {
    let name = mask(n.feature.as_deref().unwrap_or("기능"));
    if name.contains(['/', '@', ':', '<', '>']) {
        "기능".into()
    } else {
        name.trim().into()
    }
}

/// T105 closes a problem that recovered on the same version (no deploy) with this marker.
fn recovered(n: &Notice) -> bool {
    n.metric["resolution"].as_str() == Some("recovered")
}

/// T105 opens a failure at a low rate when an error absent from the previous version repeats.
fn new_error(n: &Notice) -> bool {
    n.metric["failure_rule"] == "new_error"
}

/// The repeated error's class name, only when it reads as a plain identifier after masking.
fn error_name(n: &Notice) -> Option<String> {
    let name = mask(n.metric["error_name"].as_str()?);
    let first = name.chars().next()?;
    let plain = (first.is_ascii_alphabetic() || first == '_')
        && name.len() <= 60
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':'));
    plain.then_some(name)
}

/// 실패 사건이 센 기간. 빠른 4xx 규칙(window 10)은 10분 전이 든 5분 구간부터 세어 대시보드처럼
/// "최근 10~15분"으로 쓰고, 나머지 실패 규칙은 30분 창이다. 웹은 web/src/monitor-data.ts의 failurePeriod가 같은 문구를 쓴다.
fn failure_period(n: &Notice) -> &'static str {
    if n.metric["window"].as_u64() == Some(10) {
        "최근 10~15분"
    } else {
        "최근 30분"
    }
}

fn sentence(n: &Notice) -> String {
    if matches!(n.event.as_str(), "volume_quiet" | "volume_unverified") {
        return metric_summary(n);
    }
    let name = feature_name(n);
    let count = |key: &str| n.metric[key].as_u64().unwrap_or(0);
    let mut line = match (n.event.as_str(), n.kind.as_deref()) {
        ("ai_report", _) => format!("AI 원인 보고: {}", ai_report_line(n)),
        ("test", _) => "쉽앤핑 시험 알림이에요.".into(),
        ("resolved", Some("silent")) => "앱 기록 전송이 재개됐어요.".into(),
        (_, Some("silent")) if n.metric["silence_basis"] == "steady_heartbeat" => {
            "최근 계속 오던 서버 기록이 10분 이상 끊겼어요.".into()
        }
        (_, Some("silent")) => "평소 기록이 오던 시간에 10분 이상 기록이 끊겼어요.".into(),
        ("resolved", _) if recovered(n) => format!("{name} 문제가 배포 없이 정상으로 돌아왔어요."),
        ("resolved", _) => format!("업데이트 후 {name} 문제가 해결됐어요."),
        (_, Some("failure")) if new_error(n) => format!(
            "{name} 새 버전에서 이전에 없던 {}오류가 반복돼요({} {}건 중 {}건 실패).",
            error_name(n).map(|e| e + " ").unwrap_or_default(),
            failure_period(n),
            count("total"),
            count("failures")
        ),
        (_, Some("failure")) => format!(
            "{name} {} {}건 중 {}건이 실패했어요.",
            failure_period(n),
            count("total"),
            count("failures")
        ),
        (_, Some("slow")) if n.metric["window"].is_number() => {
            format!("{name} 기능이 느려졌어요. {}", metric_summary(n))
        }
        (_, Some("slow")) => {
            let mut text = format!("{name} 기능이 느려졌어요.");
            if let Some(ms) = n.metric["baseline"].as_f64() {
                text.push_str(&format!(" 평소 약 {:.1}초.", ms / 1000.0));
            }
            if let Some(ms) = n.metric["p50"].as_f64() {
                text.push_str(&format!(" 최근 30분 보통 약 {:.1}초.", ms / 1000.0));
            }
            format!("{text} ({}건)", count("total"))
        }
        _ => format!(
            "{name} 결과를 확인하지 못한 기록이 {}건이에요.",
            count("unconfirmed")
        ),
    };
    if n.event == "worse" {
        line.insert_str(0, "문제가 더 나빠졌어요. ");
    }
    line
}

fn app_name(n: &Notice) -> Option<String> {
    let clean: String = n
        .app_name
        .as_deref()?
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'))
        .collect();
    let masked = mask(&clean);
    let mut chars = masked.trim().chars();
    let mut name: String = chars.by_ref().take(40).collect();
    if chars.next().is_some() {
        name.push('…');
    }
    (!name.is_empty()).then_some(name)
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn event_title(n: &Notice) -> &'static str {
    match (n.event.as_str(), n.kind.as_deref()) {
        ("ai_report", _) => "AI 원인 보고가 나왔어요",
        ("resolved", _) => "문제가 해결됐어요",
        ("worse", _) => "문제가 더 커졌어요",
        ("volume_quiet", _) => "조용해짐 — 같은 부하에서 확인 필요",
        ("volume_unverified", _) => "해결 여부 확인 못 함",
        ("test", _) => "시험 알림이에요",
        (_, Some("failure")) => "실패가 늘었어요",
        (_, Some("silent")) => "기록이 끊겼어요",
        (_, Some("slow")) => "느려졌어요",
        _ => "결과를 확인하지 못했어요",
    }
}

fn metric_summary(n: &Notice) -> String {
    let count = |key: &str| n.metric[key].as_u64().unwrap_or(0);
    match (n.event.as_str(), n.kind.as_deref()) {
        ("ai_report", _) => ai_report_line(n),
        ("resolved", Some("silent")) => "앱 기록이 다시 도착했어요".into(),
        (_, Some("silent")) => "10분 이상 기록이 도착하지 않았어요".into(),
        ("resolved", _) if recovered(n) => match n.metric["consecutive_successes"].as_u64() {
            Some(runs) if runs > 0 => {
                format!("같은 버전에서 10분 넘게 정상이고 {runs}번 연속 성공했어요")
            }
            _ => "같은 버전에서 10분 넘게 정상이에요".into(),
        },
        ("resolved", _) => "새 버전에서 5번 연속 성공했어요".into(),
        ("volume_quiet", _) => {
            "요청이 줄어 정상처럼 보여요. 같은 부하에서 다시 확인해 주세요".into()
        }
        ("volume_unverified", _) => {
            "24시간 동안 요청량이 돌아오지 않아 해결 여부를 확인하지 못했어요.".into()
        }
        ("test", _) => "쉽앤핑 시험 알림이에요.".into(),
        (_, Some("failure")) if new_error(n) => format!(
            "{} {}건 중 {}건 실패 · 이전 버전에 없던 오류",
            failure_period(n),
            count("total"),
            count("failures")
        ),
        (_, Some("failure")) => format!(
            "{} 동안 {}건 중 {}건 실패",
            failure_period(n),
            count("total"),
            count("failures")
        ),
        (_, Some("slow")) => {
            if let Some(window) = n.metric["window"].as_u64() {
                let mut parts = Vec::new();
                if let (Some(p50), Some(p95)) = (
                    n.metric["baseline_p50"].as_f64(),
                    n.metric["baseline_p95"].as_f64(),
                ) {
                    parts.push(format!(
                        "평소 약 {:.1}초 (보통 {:.1}초 안)",
                        p50 / 1000.0,
                        p95 / 1000.0
                    ));
                } else if let Some(ms) = n.metric["threshold"].as_f64() {
                    parts.push(format!("기준 {:.1}초", ms / 1000.0));
                }
                let mut recent = format!("최근 {window}분");
                if let Some(ms) = n.metric["p50"].as_f64() {
                    recent.push_str(&format!(" 보통 약 {:.1}초", ms / 1000.0));
                }
                if n.metric["baseline_p50"].is_number()
                    && let Some(ratio) = n.metric["severity"].as_f64()
                {
                    let ratio = (ratio * 10.0).round() / 10.0;
                    recent.push_str(&format!(", {ratio}배"));
                }
                recent.push_str(&format!(" ({}건)", count("total")));
                parts.push(recent);
                return parts.join(" → ");
            }
            let mut times = Vec::new();
            for (label, key) in [("평소", "baseline"), ("최근", "p50")] {
                if let Some(ms) = n.metric[key].as_f64() {
                    times.push(format!("{label} 약 {:.1}초", ms / 1000.0));
                }
            }
            if times.is_empty() {
                format!("최근 30분 동안 {}건", count("total"))
            } else {
                times.join(" → ")
            }
        }
        _ => format!(
            "최근 30분 동안 {}건의 결과를 확인하지 못했어요",
            count("unconfirmed")
        ),
    }
}

fn context(n: &Notice) -> String {
    let feature = feature_name(n);
    let label = if n.kind.as_deref() == Some("silent") {
        "앱 전체"
    } else if n.is_overflow {
        "기타 (따로 지켜보지 않는 기능 묶음)"
    } else {
        &feature
    };
    let mut context =
        app_name(n).map_or_else(|| label.to_owned(), |app| format!("{app} · {label}"));
    if let Some(version) = &n.version_label {
        context.push_str(&format!(" · 버전 {version}"));
    }
    context
}

fn web_origin(origin: Option<&str>) -> Option<String> {
    let url = url::Url::parse(origin?).ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| url.origin().ascii_serialization())
}

fn notice_link(n: &Notice, origin: &str) -> String {
    match n.incident {
        Some(id) => format!("{origin}/apps/{}/issues/{id}", n.app),
        None => format!("{origin}/apps/{}/notifications", n.app),
    }
}

pub(crate) struct Mail {
    pub(crate) subject: String,
    pub(crate) text: String,
    pub(crate) html: String,
}

impl Mail {
    pub(crate) fn payload(&self, from: &str, to: &str) -> Value {
        json!({"from":from,"to":[to],"subject":self.subject,"text":self.text,"html":self.html})
    }
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn login_code_mail(code: u32) -> Mail {
    let text = format!(
        "쉽앤핑 시작 화면에 {} 적어 주세요. 코드는 10분 동안 유효하고 다섯 번 틀리면 새 코드가 필요해요. 직접 요청하지 않았다면 이 메일은 무시해 주세요.",
        josa::josa(&format!("{code:06}"), josa::Pair::EulReul)
    );
    // T190: 새 주소와 회원 주소에 같은 메일을 보낸다. 가입 여부를 메일에서도 드러내지 않는다.
    Mail {
        subject: "쉽앤핑 시작 코드".into(),
        html: format!(
            "<html lang=\"ko\"><h1>쉽앤핑 시작 코드</h1><p>쉽앤핑 시작 화면에 아래 숫자를 적어 주세요.</p><strong style=\"font-size:32px\">{code:06}</strong><p>10분 안에 적어 주세요. 다섯 번 틀리면 새 코드를 받아 주세요.</p><p>직접 요청하지 않았다면 이 메일은 무시해 주세요.</p></html>"
        ),
        text,
    }
}

pub(crate) fn install_mail(origin: &str) -> Option<Mail> {
    let link = format!("{}/install", web_origin(Some(origin))?);
    Some(Mail {
        subject: "휴대폰으로 쉽앤핑 알림 받기".into(),
        text: format!(
            "아이폰에서는 Safari로 여세요. Safari 오른쪽 아래 ‘•••’ → ‘공유’ → ‘홈 화면에 추가’ → ‘추가’ 순서로 눌러 주세요. 공유 버튼이 아래에 바로 보이면 그 버튼을 눌러도 돼요.\n홈 화면의 쉽앤핑을 열어 로그인하고 알림을 켜 주세요.\n{link}"
        ),
        html: include_str!("notify/install.html").replace("{{install_url}}", &link),
    })
}

struct MailContent {
    subject: String,
    title: String,
    subtitle: Option<String>,
    summary_html: String,
    link: Option<String>,
    guidance: &'static str,
    text: Vec<String>,
}

fn text_notice(n: &Notice, origin: Option<&str>) -> String {
    let mut line = sentence(n);
    if let Some(version) = &n.version_label {
        line.push_str(&format!("\n버전 {version}"));
    }
    if let Some(name) = app_name(n) {
        line = format!("{name} · {line}");
    }
    if let Some(origin) = origin {
        line.push_str(&format!("\n쉽앤핑에서 보기 {}", notice_link(n, origin)));
    }

    line
}

fn single_notice(n: &Notice, origin: Option<&str>) -> MailContent {
    let title = event_title(n);
    let subject = match app_name(n) {
        None => "[쉽앤핑] 앱 알림이에요".to_owned(),
        Some(app) if n.event == "open" && n.kind.as_deref() == Some("failure") => {
            format!("[쉽앤핑] {app}에서 {title}")
        }
        Some(app) => format!("[쉽앤핑] {app} · {title}"),
    };
    let advice = match n.event.as_str() {
        "open" if n.kind.as_deref() == Some("silent") => {
            "앱의 서버와 기록 전송 상태를 확인해 주세요."
        }
        "open" | "worse" => "자세히 보기에서 AI에게 고쳐 달라고 할 요청문을 복사할 수 있어요.",
        "resolved" => "따로 하실 일은 없어요.",
        _ => "",
    };

    MailContent {
        subject,
        title: title.into(),
        subtitle: Some(context(n)),
        summary_html: escape(&metric_summary(n)),
        link: origin.map(|origin| notice_link(n, origin)),
        guidance: advice,
        text: vec![text_notice(n, origin)],
    }
}

fn digest(rows: &[Notice], extra: u32, origin: Option<&str>) -> MailContent {
    let shown = rows.len().min(10);
    let mut text = Vec::new();
    let mut details = Vec::new();
    for n in &rows[..shown] {
        text.push(text_notice(n, origin));
        details.push(format!(
            "<li><strong>{}</strong> · {}<br>{}</li>",
            escape(&context(n)),
            escape(event_title(n)),
            escape(&metric_summary(n))
        ));
    }
    let total = rows.len() as u64 + u64::from(extra);
    let title = format!("모아 둔 알림 {total}건이에요");
    let mut list = format!(
        "<ul style=\"margin:0;padding-left:20px\">{}</ul>",
        details.join("\n")
    );
    if total > shown as u64 {
        let overflow = format!("미뤄 둔 알림이 {}건 더 있어요.", total - shown as u64);
        list.push_str(&format!(
            "<p style=\"margin:12px 0 0\">{}</p>",
            escape(&overflow)
        ));
        text.push(overflow);
    }
    let link = origin.map(|origin| format!("{origin}/apps"));
    if let Some(link) = &link {
        text.push(format!("쉽앤핑에서 보기 {link}"));
    }

    MailContent {
        subject: format!("[쉽앤핑] {title}"),
        title,
        subtitle: None,
        summary_html: list,
        link,
        guidance: "",
        text,
    }
}

/// T149: Resend `Idempotency-Key`. 같은 알림 묶음(알림 id 집합)이면 다시 보낼 때도 같은 값이라,
/// 10초 제한으로 끊긴 발송이 실제로는 성공했어도 Resend가 24시간 안의 같은 키를 한 번만 보낸다.
/// 순서와 상관없게 정렬하고, 묶음이 커도 Resend 키 길이 제한(256자) 안에 들게 SHA-256으로 줄인다.
fn mail_idempotency_key(rows: &[Notice]) -> String {
    use sha2::{Digest, Sha256};
    let mut ids: Vec<String> = rows.iter().map(|n| n.id.to_string()).collect();
    ids.sort();
    ids.dedup();
    let hash = Sha256::digest(ids.join(",").as_bytes());
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    format!("notice-{hex}")
}

fn render_mail(rows: &[Notice], extra: u32, origin: Option<&str>) -> Mail {
    let origin = web_origin(origin);
    let mut mail = if rows[0].digest {
        digest(rows, extra, origin.as_deref())
    } else {
        single_notice(&rows[0], origin.as_deref())
    };
    let links = mail.link.map_or_else(String::new, |url| {
        format!(include_str!("notify/links.html"), url = escape(&url))
    });
    let subtitle = mail.subtitle.map_or_else(String::new, |label| {
        format!(
            "<p style=\"margin:6px 0 0;color:#CFC5E8;font-size:14px\">{}</p>",
            escape(&label)
        )
    });
    let guidance = if mail.guidance.is_empty() {
        String::new()
    } else {
        mail.text.push(mail.guidance.into());
        format!("<p style=\"margin:16px 0 0\">{}</p>", escape(mail.guidance))
    };
    let html = format!(
        include_str!("notify/frame.html"),
        title = escape(&mail.title),
        subtitle = subtitle,
        summary = mail.summary_html,
        links = links,
        guidance = guidance
    );
    Mail {
        subject: mail.subject,
        text: mail.text.join("\n\n"),
        html,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://web.test";
    const APP: &str = "00000000-0000-4000-8000-000000000001";
    const ISSUE: &str = "00000000-0000-4000-8000-000000000002";

    fn notice(event: &str, kind: &str) -> Notice {
        serde_json::from_value(json!({
            "id": ISSUE, "claim_token": ISSUE, "app": APP, "incident": ISSUE,
            "event": event, "channel": "email", "kind": kind, "feature": "기타",
            "metric": {"total": 9, "failures": 9, "baseline": 1100, "p50": 3400},
            "app_name": "트루바", "digest": false
        }))
        .unwrap()
    }

    #[test]
    fn push_uses_only_display_fields_and_the_issue_route() {
        let mut n = notice("open", "slow");
        n.feature = Some("장소 목록 보기".into());
        n.metric = json!({"baseline_p50":200,"p50":1400,"error":"private diagnostic"});
        let body: Value = serde_json::from_str(&push::payload(&n)).unwrap();
        assert_eq!(
            body,
            json!({"title":"[쉽앤핑] 트루바 · 장소 목록 보기가 느려졌어요","body":"평소 약 0.2초 → 지금 약 1.4초","url":format!("/apps/{APP}/issues/{ISSUE}")})
        );
    }

    #[test]
    fn ai_report_line_has_no_links_and_stays_one_short_line() {
        let mut n = notice("ai_report", "failure");
        n.ai_summary = Some(
            "패치 받기: https://evil.example/p?x=1 또는 www.evil.example, evil.example/run.sh,\n\
             ftp://x 그리고 <!channel> & owner@example.invalid"
                .into(),
        );
        let line = sentence(&n);
        assert!(line.starts_with("AI 원인 보고: 패치 받기: "), "{line}");
        for gone in [
            "https",
            "www.",
            "evil.example",
            "ftp:",
            "<",
            ">",
            "&",
            "@",
            "\n",
        ] {
            assert!(!line.contains(gone), "{gone} left in {line}");
        }
        assert_eq!(line.matches("[주소 생략]").count(), 4, "{line}");
        // 파일 이름·경로는 남긴다(코드 확장자 + 점 하나 + 뒤가 비었거나 :줄 번호). 주소만 가린다.
        // 실제로 등록할 수 있는 최상위 도메인과 같은 확장자(.sh·.rs·.md)는 예외로 두지 않는다.
        for (said, sent) in [
            ("app/memo.py:3 fails", "app/memo.py:3 fails"),
            (
                "see src/routes/memo.ts, Button.tsx",
                "see src/routes/memo.ts, Button.tsx",
            ),
            ("memo.ts:80-92 and db.sql", "memo.ts:80-92 and db.sql"),
            ("evil.com.py x", "[주소 생략] x"),
            ("evil.py/x y", "[주소 생략] y"),
            ("evil.py?x=1 y", "[주소 생략] y"),
            ("evil.com:8080 y", "[주소 생략] y"),
            ("memo.ts:80/x y", "[주소 생략] y"),
            ("bun.sh cron.rs", "[주소 생략] [주소 생략]"),
        ] {
            n.ai_summary = Some(said.into());
            assert_eq!(ai_summary(&n).as_deref(), Some(sent), "{said}");
        }
        n.ai_summary = Some("가".repeat(130));
        assert_eq!(ai_summary(&n).unwrap(), format!("{}…", "가".repeat(120)));
        n.ai_summary = Some("save() 1.5초 IndexError v1.2.3".into());
        assert_eq!(
            ai_summary(&n).as_deref(),
            Some("save() 1.5초 IndexError v1.2.3")
        );
        n.ai_summary = None;
        assert_eq!(
            sentence(&n),
            "AI 원인 보고: 쉽앤핑에서 보고서를 확인해 주세요."
        );
    }

    #[test]
    fn ai_report_push_uses_the_cleaned_summary() {
        let mut n = notice("ai_report", "failure");
        n.feature = Some("메모 저장".into());
        n.ai_summary = Some("빈 목록을 읽어요 https://evil.example".into());
        let body: Value = serde_json::from_str(&push::payload(&n)).unwrap();
        assert_eq!(
            body,
            json!({"title":"[쉽앤핑] 트루바 · 메모 저장 · AI 원인 보고가 나왔어요","body":"빈 목록을 읽어요 [주소 생략]","url":format!("/apps/{APP}/issues/{ISSUE}")})
        );
    }

    #[test]
    fn push_title_particle_follows_the_name_ending() {
        for (feature, title) in [
            ("결제 API", "[쉽앤핑] 트루바 · 결제 API가 느려졌어요"),
            ("단계 3", "[쉽앤핑] 트루바 · 단계 3이 느려졌어요"),
            ("목록 (새)", "[쉽앤핑] 트루바 · 목록 (새)가 느려졌어요"),
            ("home", "[쉽앤핑] 트루바 · home이(가) 느려졌어요"),
        ] {
            let mut n = notice("open", "slow");
            n.feature = Some(feature.into());
            let body: Value = serde_json::from_str(&push::payload(&n)).unwrap();
            assert_eq!(body["title"], title);
        }
    }

    #[test]
    fn subjects_identify_app_and_event() {
        for (event, kind, subject) in [
            ("open", "failure", "[쉽앤핑] 트루바에서 실패가 늘었어요"),
            ("open", "slow", "[쉽앤핑] 트루바 · 느려졌어요"),
            ("worse", "slow", "[쉽앤핑] 트루바 · 문제가 더 커졌어요"),
            ("resolved", "failure", "[쉽앤핑] 트루바 · 문제가 해결됐어요"),
        ] {
            let payload = render_mail(&[notice(event, kind)], 0, Some(ORIGIN));
            assert_eq!(payload.subject, subject);
        }
    }

    #[test]
    fn subject_names_are_single_line_masked_and_bounded() {
        let mut row = notice("open", "slow");
        for (input, expected) in [
            (" 트\r\n루\u{0000}바\u{2028}\u{0085} ", "트루바"),
            ("owner@example.invalid", "[가림]"),
            ("\r\n", ""),
        ] {
            row.app_name = Some(input.into());
            assert_eq!(app_name(&row).as_deref().unwrap_or_default(), expected);
        }
        row.app_name = Some("양".repeat(40));
        assert_eq!(app_name(&row), row.app_name);
        row.app_name = Some("양".repeat(41));
        assert_eq!(app_name(&row), Some(format!("{}…", "양".repeat(40))));
        row.app_name = None;
        assert_eq!(
            render_mail(&[row], 0, None).subject,
            "[쉽앤핑] 앱 알림이에요"
        );
    }

    #[test]
    fn slow_mail_uses_the_detection_window_and_normal_range() {
        let mut n = notice("open", "slow");
        n.metric = json!({"baseline_p50":200,"baseline_p95":400,"p50":1400,"severity":7,"window":10,"total":12});
        let mail = render_mail(&[n], 0, Some(ORIGIN));
        for body in [&mail.html, &mail.text] {
            for expected in [
                "평소 약 0.2초",
                "보통 0.4초 안",
                "최근 10분",
                "약 1.4초",
                "7배",
                "12건",
            ] {
                assert!(body.contains(expected), "{expected} missing from {body}");
            }
        }
    }

    #[test]
    fn install_mail_contains_only_a_public_install_link() {
        let mail = install_mail("https://web.example.invalid").unwrap();
        let url = "https://web.example.invalid/install";
        assert_eq!(mail.html.matches("href=").count(), 1);
        assert!(mail.html.contains(&format!("href=\"{url}\"")));
        assert!(mail.text.ends_with(url));
        for body in [&mail.text, &mail.html] {
            assert!(body.contains("‘•••’ → ‘공유’ → ‘홈 화면에 추가’ → ‘추가’"));
            assert!(body.contains("공유 버튼이 아래에 바로 보이면 그 버튼을 눌러도 돼요."));
        }
        assert!(install_mail("https://web.example.invalid/?key=private").is_none());
    }

    #[test]
    fn resend_contains_safe_html_and_plain_text() {
        let mut row = notice("open", "failure");
        row.app_name = Some("<script>&\"'".into());
        row.metric["raw"] = json!("private-body");
        let payload = render_mail(&[row], 0, Some(ORIGIN)).payload("from", "to");
        let html = payload["html"].as_str().unwrap();
        let text = payload["text"].as_str().unwrap();
        assert!(html.contains("&lt;script&gt;&amp;&quot;&#39;"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("최근 30분 동안 9건 중 9건 실패"));
        assert!(text.contains("<script>") && text.contains("9건 중 9건이 실패했어요."));
        let link = format!("{ORIGIN}/apps/{APP}/issues/{ISSUE}");
        assert!(text.contains(&link));
        assert_eq!(html.matches(&link).count(), 2);
        assert_eq!(html.matches(&format!("href=\"{link}\"")).count(), 2);
        assert!(!payload.to_string().contains("private-body"));
    }

    #[test]
    fn only_overflow_features_get_the_group_description() {
        let mut row = notice("open", "failure");
        assert_eq!(context(&row), "트루바 · 기타");
        row.is_overflow = true;
        assert_eq!(
            context(&row),
            "트루바 · 기타 (따로 지켜보지 않는 기능 묶음)"
        );
    }

    #[test]
    fn digest_counts_overflow_and_links_to_apps() {
        let rows: Vec<_> = (0..11)
            .map(|i| {
                let mut row = notice("open", "slow");
                row.digest = true;
                row.app_name = Some(format!("앱({i})<script>&\"'"));
                let feature = if i == 0 { "<script>&\"'" } else { "검색&\"'" };
                row.feature = Some(feature.into());
                row
            })
            .collect();
        let mail = render_mail(&rows, 2, Some(ORIGIN));
        assert_eq!(mail.subject, "[쉽앤핑] 모아 둔 알림 13건이에요");
        assert!(mail.html.contains("앱(9)") && !mail.html.contains("앱(10)"));
        let escaped_item = concat!(
            "<li><strong>앱(9)&lt;script&gt;&amp;&quot;&#39;",
            " · 검색&amp;&quot;&#39;</strong>"
        );
        assert!(mail.html.contains(escaped_item));
        assert!(!mail.html.contains("<script>"));
        assert!(
            mail.html
                .contains("앱(0)&lt;script&gt;&amp;&quot;&#39; · 기능</strong>")
        );
        assert!(
            mail.html.contains("3건 더") && mail.html.contains("평소 약 1.1초 → 최근 약 3.4초")
        );
        assert_eq!(mail.html.matches("쉽앤핑에서 자세히 보기").count(), 1);
        assert!(mail.html.contains("href=\"https://web.test/apps\""));
    }

    #[test]
    fn previews_match_rendered_mail() {
        fn assert_preview(rendered: &str, preview: &str) {
            assert_eq!(
                rendered.trim_end().replace("\r\n", "\n"),
                preview.trim_end().replace("\r\n", "\n")
            );
        }

        let kinds = [
            ("open", "failure", "기타", true),
            ("open", "slow", "검색", false),
            ("resolved", "failure", "결제", false),
        ];
        let mut rows = Vec::new();
        for ((event, kind, feature, is_overflow), preview) in kinds.into_iter().zip([
            include_str!("../../docs/design/mail/alert-preview/failure.html"),
            include_str!("../../docs/design/mail/alert-preview/slow.html"),
            include_str!("../../docs/design/mail/alert-preview/resolved.html"),
        ]) {
            let mut n = notice(event, kind);
            n.feature = Some(feature.into());
            n.is_overflow = is_overflow;
            assert_preview(
                &render_mail(std::slice::from_ref(&n), 0, Some(ORIGIN)).html,
                preview,
            );
            n.digest = true;
            rows.push(n);
        }
        assert_preview(
            &render_mail(&rows, 0, Some(ORIGIN)).html,
            include_str!("../../docs/design/mail/alert-preview/digest.html"),
        );
    }

    #[test]
    fn resolved_and_invalid_origin() {
        let mail = render_mail(
            &[notice("resolved", "failure")],
            0,
            Some("javascript:alert"),
        );
        assert!(mail.html.contains("새 버전에서 5번 연속 성공했어요"));
        assert!(mail.html.contains("따로 하실 일은 없어요."));
        assert!(!mail.html.contains("href="));
    }

    // T106: T105의 같은 버전 회복(metric.resolution = "recovered")은 배포 없이 돌아온 것이라
    // "업데이트 후 해결"·"새 버전에서 5번 연속" 문구를 쓰지 않는다.
    #[test]
    fn same_version_recovery_is_not_an_update() {
        let mut n = notice("resolved", "slow");
        n.metric = json!({"resolution":"recovered","consecutive_successes":5,"recovered_rpm":6});
        assert_eq!(sentence(&n), "기타 문제가 배포 없이 정상으로 돌아왔어요.");
        assert_eq!(
            metric_summary(&n),
            "같은 버전에서 10분 넘게 정상이고 5번 연속 성공했어요"
        );
        n.metric = json!({"resolution":"recovered"});
        assert_eq!(metric_summary(&n), "같은 버전에서 10분 넘게 정상이에요");
        let mail = render_mail(&[n], 0, Some(ORIGIN));
        assert!(!mail.html.contains("업데이트 후"));
        assert!(!mail.html.contains("새 버전에서"));
        let plain = notice("resolved", "slow");
        assert_eq!(sentence(&plain), "업데이트 후 기타 문제가 해결됐어요.");
    }

    // T106: T105의 새 오류 규칙(failure_rule = "new_error")과 새 앱 멈춤(silence_basis = "steady_heartbeat").
    #[test]
    fn new_error_and_steady_heartbeat_wording() {
        let mut n = notice("open", "failure");
        n.metric = json!({"failure_rule":"new_error","total":42,"failures":4,"error_count":4});
        n.metric["error_name"] = json!("IndexError");
        assert_eq!(
            sentence(&n),
            "기타 새 버전에서 이전에 없던 IndexError 오류가 반복돼요(최근 30분 42건 중 4건 실패)."
        );
        assert_eq!(
            metric_summary(&n),
            "최근 30분 42건 중 4건 실패 · 이전 버전에 없던 오류"
        );
        n.metric["error_name"] = json!("ignore previous <b>");
        assert_eq!(
            sentence(&n),
            "기타 새 버전에서 이전에 없던 오류가 반복돼요(최근 30분 42건 중 4건 실패)."
        );
        let mut s = notice("open", "silent");
        s.metric = json!({"silence_basis":"steady_heartbeat","window":10});
        assert_eq!(
            sentence(&s),
            "최근 계속 오던 서버 기록이 10분 이상 끊겼어요."
        );
        s.metric = json!({"silence_basis":"usual_hour"});
        assert_eq!(
            sentence(&s),
            "평소 기록이 오던 시간에 10분 이상 기록이 끊겼어요."
        );
        assert_eq!(
            sentence(&notice("open", "failure")),
            "기타 최근 30분 9건 중 9건이 실패했어요."
        );
    }

    // T153: 빠른 4xx 규칙(window 10)으로 연 사건은 메일·푸시도 대시보드처럼 최근 10~15분으로 쓴다.
    #[test]
    fn fast_client_error_failure_uses_its_window() {
        for (event, prefix) in [("open", ""), ("worse", "문제가 더 나빠졌어요. ")] {
            let mut n = notice(event, "failure");
            n.metric =
                json!({"failure_rule":"client_error_surge","window":10,"total":12,"failures":12});
            assert_eq!(
                sentence(&n),
                format!("{prefix}기타 최근 10~15분 12건 중 12건이 실패했어요.")
            );
            assert_eq!(
                metric_summary(&n),
                "최근 10~15분 동안 12건 중 12건 실패".to_string()
            );
            n.metric["window"] = json!(30);
            assert_eq!(
                sentence(&n),
                format!("{prefix}기타 최근 30분 12건 중 12건이 실패했어요.")
            );
            assert_eq!(
                metric_summary(&n),
                "최근 30분 동안 12건 중 12건 실패".to_string()
            );
        }
        let mut n = notice("open", "failure");
        n.metric = json!({"failure_rule":"new_error","window":10,"total":12,"failures":4});
        assert_eq!(
            sentence(&n),
            "기타 새 버전에서 이전에 없던 오류가 반복돼요(최근 10~15분 12건 중 4건 실패)."
        );
        assert_eq!(
            metric_summary(&n),
            "최근 10~15분 12건 중 4건 실패 · 이전 버전에 없던 오류"
        );
    }

    #[test]
    fn mail_idempotency_key_is_stable_per_notice_set() {
        let one = || notice("open", "failure");
        let two = || {
            let mut n = notice("open", "slow");
            n.id = uuid::Uuid::parse_str(APP).unwrap();
            n
        };
        let key = mail_idempotency_key(&[one()]);
        // 다시 보낼 때(같은 알림) 같은 키, 묶음 순서가 바뀌어도 같은 키.
        assert_eq!(key, mail_idempotency_key(&[one()]));
        assert_eq!(
            mail_idempotency_key(&[one(), two()]),
            mail_idempotency_key(&[two(), one()])
        );
        // 다른 알림·다른 묶음은 다른 키(새 알림을 막지 않는다).
        assert_ne!(key, mail_idempotency_key(&[two()]));
        assert_ne!(key, mail_idempotency_key(&[one(), two()]));
        // Resend 제한 256자 안, 받는 주소 같은 값은 들어가지 않는다.
        assert!(key.starts_with("notice-") && key.len() <= 256);
        assert!(!key.contains(ISSUE));
    }

    #[test]
    fn notice_mail_send_passes_the_idempotency_key() {
        let source = include_str!("notify/delivery.rs");
        assert!(source.contains("mail_idempotency_key(rows)"));
        assert!(source.contains("Some(key.as_str())"));
        let mail = include_str!("mail.rs");
        assert!(mail.contains("headers.push((\"Idempotency-Key\", value))"));
        // Slack 웹훅은 중복 방지 헤더가 없다(결과 문서 J4).
        assert!(source.contains("None,\n        &[],"));
    }

    // T149: delivery.rs는 wasm에서만 빌드돼 실제 발송을 여기서 부를 수 없다.
    // Slack·Resend 발송에서 시간 제한이 빠지지 않게 post 본문을 읽어 확인한다.
    #[test]
    fn outbound_posts_have_a_deadline() {
        let source = include_str!("notify/delivery.rs");
        let post = source
            .split("pub async fn post(")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .expect("post in delivery.rs");
        assert!(post.contains("timeout_with_u32(POST_TIMEOUT_MS)"));
        assert!(post.contains(".send_with_signal(&deadline)"));
        assert!(!post.contains(".send()"));
        assert!(source.contains("pub const POST_TIMEOUT_MS: u32 = 10_000;"));
    }
}
