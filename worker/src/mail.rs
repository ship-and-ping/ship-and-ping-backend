//! Every email the Worker sends leaves through here.
//!
//! With `SMTP_USER` and `SMTP_PASSWORD` set the mail goes to Gmail SMTP over implicit TLS;
//! otherwise it keeps using the Resend HTTP API. Logs carry only a stage and a reply code:
//! never the password, the recipient or the body.
use crate::notify::Mail;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::fmt;

pub(crate) const SENDER_NAME: &str = "쉽앤핑";
const DEFAULT_HOST: &str = "smtp.gmail.com";
const DEFAULT_PORT: u16 = 465;
const MAX_REPLY_BYTES: usize = 16 * 1024;

pub(crate) struct Smtp {
    pub host: String,
    pub port: u16,
    pub user: String,
    password: String,
    pub from: String,
}

pub(crate) enum Transport {
    Smtp(Smtp),
    Resend { key: String, from: String },
}

impl fmt::Debug for Transport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Transport::Smtp(s) => write!(f, "Smtp({}:{}, password: <redacted>)", s.host, s.port),
            Transport::Resend { .. } => f.write_str("Resend(key: <redacted>)"),
        }
    }
}

/// The address inside `MAIL_FROM`, which may be `addr` or `Name <addr>`.
fn address(raw: &str) -> &str {
    match (raw.find('<'), raw.rfind('>')) {
        (Some(start), Some(end)) if start < end => raw[start + 1..end].trim(),
        _ => raw.trim(),
    }
}

fn plain_address(addr: &str) -> bool {
    let mut parts = addr.split('@');
    matches!((parts.next(), parts.next(), parts.next()), (Some(l), Some(d), None) if !l.is_empty() && !d.is_empty())
        && addr.len() <= 254
        && addr.bytes().all(|b| {
            b.is_ascii_graphic()
                && !matches!(b, b'<' | b'>' | b'(' | b')' | b',' | b';' | b'"' | b'\\')
        })
}

/// Picks the transport from Worker settings. `None` means mail is not configured.
pub(crate) fn transport(get: impl Fn(&str) -> Option<String>) -> Option<Transport> {
    let get = |name: &str| {
        get(name)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    if let (Some(user), Some(password)) = (get("SMTP_USER"), get("SMTP_PASSWORD")) {
        let port = match get("SMTP_PORT") {
            None => DEFAULT_PORT,
            Some(raw) => raw.parse().ok().filter(|p| *p != 0)?,
        };
        // A Resend test sender cannot be used through Gmail; Gmail would rewrite it anyway.
        let from = get("MAIL_FROM")
            .map(|raw| address(&raw).to_string())
            .filter(|addr| !addr.ends_with("@resend.dev"))
            .unwrap_or_else(|| user.clone());
        if !plain_address(&from) {
            return None;
        }
        return Some(Transport::Smtp(Smtp {
            host: get("SMTP_HOST").unwrap_or_else(|| DEFAULT_HOST.into()),
            port,
            user,
            password,
            from,
        }));
    }
    Some(Transport::Resend {
        key: get("RESEND_API_KEY")?,
        from: get("MAIL_FROM")?,
    })
}

/// How a send ended. An `Err` from `send` means the outcome is unknown (the mail may be out).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    Accepted,
    /// Definitely not sent: the HTTP status or SMTP reply code, 0 when no reply was read.
    Rejected {
        code: u16,
    },
}

/// Resend 응답 상태를 발송 결과로(T149). 중복 방지 키를 붙였을 때 409는 같은 키의 앞 요청이 이미
/// 받아졌거나 처리 중이라는 뜻이다(`invalid_idempotent_request`·`concurrent_idempotent_requests`).
/// 키는 같은 알림 묶음에만 다시 쓰이므로 이미 간 것으로 센다. 실패로 세면 1·2·4분 뒤 같은 키로
/// 다시 보내 또 409를 받다가, 메일은 갔는데 알림 기록은 '실패'로 끝난다.
pub(crate) fn resend_delivery(status: u16, keyed: bool) -> Delivery {
    if (200..300).contains(&status) || (keyed && status == 409) {
        Delivery::Accepted
    } else {
        Delivery::Rejected { code: status }
    }
}

/// RFC 2047 encoded words, folded so every line stays under 78 characters.
pub(crate) fn encode_header(value: &str) -> String {
    if value.bytes().all(|b| (0x20..0x7f).contains(&b)) && value.len() <= 60 {
        return value.into();
    }
    let mut words = Vec::new();
    let mut chunk = String::new();
    for c in value.chars().filter(|c| !c.is_control()) {
        if chunk.len() + c.len_utf8() > 39 {
            words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&chunk)));
            chunk.clear();
        }
        chunk.push(c);
    }
    if !chunk.is_empty() || words.is_empty() {
        words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&chunk)));
    }
    words.join("\r\n ")
}

fn base64_lines(body: &str) -> String {
    let encoded = STANDARD.encode(body);
    encoded
        .as_bytes()
        .chunks(76)
        .map(|line| std::str::from_utf8(line).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\r\n")
}

fn rfc2822_date(millis: i64) -> String {
    chrono::DateTime::from_timestamp_millis(millis)
        .map(|d| d.format("%a, %d %b %Y %H:%M:%S +0000").to_string())
        .unwrap_or_default()
}

/// The DATA payload: multipart/alternative with the same text and HTML Resend received.
pub(crate) fn message(from: &str, to: &str, mail: &Mail, millis: i64, token: &str) -> String {
    let domain = from.rsplit('@').next().unwrap_or("localhost");
    let boundary = format!("=_shipandping_{token}");
    let part = |mime: &str, body: &str| {
        format!(
            "--{boundary}\r\nContent-Type: {mime}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
            base64_lines(body)
        )
    };
    format!(
        concat!(
            "From: {name} <{from}>\r\n",
            "To: <{to}>\r\n",
            "Subject: {subject}\r\n",
            "Date: {date}\r\n",
            "Message-ID: <{token}@{domain}>\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/alternative; boundary=\"{boundary}\"\r\n",
            "\r\n",
            "{text}{html}--{boundary}--\r\n"
        ),
        name = encode_header(SENDER_NAME),
        from = from,
        to = to,
        subject = encode_header(&mail.subject),
        date = rfc2822_date(millis),
        token = token,
        domain = domain,
        boundary = boundary,
        text = part("text/plain", &mail.text),
        html = part("text/html", &mail.html),
    )
}

/// Collects server bytes and yields the code of each complete (possibly multi-line) reply.
#[derive(Default)]
pub(crate) struct Replies {
    buf: Vec<u8>,
}

impl Replies {
    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    /// `None`: need more bytes. `Some(Err(()))`: malformed or oversized reply.
    pub fn next(&mut self) -> Option<Result<u16, ()>> {
        let mut start = 0;
        while let Some(len) = self.buf[start..].iter().position(|b| *b == b'\n') {
            let line = &self.buf[start..start + len];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            start += len + 1;
            let code = (line.len() >= 3 && line[..3].iter().all(u8::is_ascii_digit)).then(|| {
                u16::from(line[0] - b'0') * 100
                    + u16::from(line[1] - b'0') * 10
                    + u16::from(line[2] - b'0')
            });
            let Some(code) = code else {
                return Some(Err(()));
            };
            let marker = line.get(3).copied();
            match marker {
                Some(b'-') => continue,
                None | Some(b' ') => {
                    self.buf.drain(..start);
                    return Some(Ok(code));
                }
                Some(_) => return Some(Err(())),
            }
        }
        (self.buf.len() > MAX_REPLY_BYTES).then_some(Err(()))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stage {
    Greeting,
    Ehlo,
    Auth,
    MailFrom,
    RcptTo,
    Data,
    Body,
}

impl Stage {
    pub fn name(self) -> &'static str {
        match self {
            Stage::Greeting => "greeting",
            Stage::Ehlo => "ehlo",
            Stage::Auth => "auth",
            Stage::MailFrom => "mail-from",
            Stage::RcptTo => "rcpt-to",
            Stage::Data => "data",
            Stage::Body => "body",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Step {
    /// Write these bytes, then read the next reply.
    Send(Vec<u8>),
    /// The server accepted the message. Write QUIT and close.
    Accepted(Vec<u8>),
    /// The server refused at this stage. Write QUIT and close.
    Refused { stage: Stage, code: u16 },
}

/// The SMTP conversation without I/O, so tests can play the server.
pub(crate) struct Dialog {
    stage: Stage,
    auth: String,
    from: String,
    to: String,
    data: Option<String>,
}

pub(crate) const QUIT: &[u8] = b"QUIT\r\n";

/// SMTP transparency: a line that starts with '.' gets one more.
fn dot_stuff(data: &str) -> String {
    let stuffed = data.replace("\r\n.", "\r\n..");
    if stuffed.starts_with('.') {
        format!(".{stuffed}")
    } else {
        stuffed
    }
}

impl Dialog {
    /// `None` when an address could break the command line.
    pub fn new(smtp: &Smtp, to: &str, data: String) -> Option<Self> {
        if !plain_address(to) || !plain_address(&smtp.from) {
            return None;
        }
        let auth = STANDARD.encode(format!("\0{}\0{}", smtp.user, smtp.password));
        Some(Dialog {
            stage: Stage::Greeting,
            auth,
            from: smtp.from.clone(),
            to: to.into(),
            data: Some(data),
        })
    }

    pub fn stage(&self) -> Stage {
        self.stage
    }

    /// True once the message body was handed over: a lost reply then is ambiguous.
    pub fn committed(&self) -> bool {
        self.stage == Stage::Body
    }

    pub fn on_reply(&mut self, code: u16) -> Step {
        let (ok, next, send) = match self.stage {
            Stage::Greeting => (code == 220, Stage::Ehlo, b"EHLO shipandping\r\n".to_vec()),
            Stage::Ehlo => (
                code == 250,
                Stage::Auth,
                format!("AUTH PLAIN {}\r\n", self.auth).into_bytes(),
            ),
            Stage::Auth => (
                code == 235,
                Stage::MailFrom,
                format!("MAIL FROM:<{}>\r\n", self.from).into_bytes(),
            ),
            Stage::MailFrom => (
                code == 250,
                Stage::RcptTo,
                format!("RCPT TO:<{}>\r\n", self.to).into_bytes(),
            ),
            Stage::RcptTo => (matches!(code, 250 | 251), Stage::Data, b"DATA\r\n".to_vec()),
            Stage::Data => {
                let body = self.data.take().unwrap_or_default();
                let mut body = dot_stuff(&body);
                if !body.ends_with("\r\n") {
                    body.push_str("\r\n");
                }
                body.push_str(".\r\n");
                (code == 354, Stage::Body, body.into_bytes())
            }
            Stage::Body => {
                return if code == 250 {
                    Step::Accepted(QUIT.to_vec())
                } else {
                    Step::Refused {
                        stage: Stage::Body,
                        code,
                    }
                };
            }
        };
        if !ok {
            return Step::Refused {
                stage: self.stage,
                code,
            };
        }
        self.stage = next;
        Step::Send(send)
    }
}

#[cfg(target_arch = "wasm32")]
mod io {
    use super::*;
    use futures_util::future::{Either, poll_fn, select};
    use std::pin::{Pin, pin};
    use std::task::Poll;
    use std::time::Duration;
    use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
    use worker::{ConnectionBuilder, Delay, SecureTransport, Socket, console_warn};

    const REPLY_TIMEOUT: Duration = Duration::from_secs(15);

    async fn write_all(socket: &mut Socket, mut data: &[u8]) -> std::io::Result<()> {
        while !data.is_empty() {
            let n = poll_fn(|cx| Pin::new(&mut *socket).poll_write(cx, data)).await?;
            if n == 0 {
                return Err(std::io::ErrorKind::WriteZero.into());
            }
            data = &data[n..];
        }
        poll_fn(|cx| Pin::new(&mut *socket).poll_flush(cx)).await
    }

    async fn read_some(socket: &mut Socket, buf: &mut [u8]) -> std::io::Result<usize> {
        poll_fn(|cx| {
            let mut read = ReadBuf::new(&mut *buf);
            match Pin::new(&mut *socket).poll_read(cx, &mut read) {
                Poll::Ready(Ok(())) => Poll::Ready(Ok(read.filled().len())),
                Poll::Ready(Err(e)) => Poll::Ready(Err(e)),
                Poll::Pending => Poll::Pending,
            }
        })
        .await
    }

    /// The next reply code, or `None` on close, timeout or garbage.
    async fn reply(socket: &mut Socket, replies: &mut Replies) -> Option<u16> {
        let mut buf = [0u8; 2048];
        loop {
            match replies.next() {
                Some(result) => return result.ok(),
                None => {
                    let n = {
                        let read = pin!(read_some(socket, &mut buf));
                        let timeout = pin!(Delay::from(REPLY_TIMEOUT));
                        match select(read, timeout).await {
                            Either::Left((Ok(n), _)) if n > 0 => n,
                            _ => return None,
                        }
                    };
                    replies.push(&buf[..n]);
                }
            }
        }
    }

    fn token() -> String {
        let mut bytes = [0u8; 16];
        let _ = getrandom::getrandom(&mut bytes);
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    async fn smtp(smtp: &Smtp, to: &str, mail: &Mail) -> worker::Result<Delivery> {
        let data = message(
            &smtp.from,
            to,
            mail,
            worker::Date::now().as_millis() as i64,
            &token(),
        );
        let Some(mut dialog) = Dialog::new(smtp, to, data) else {
            console_warn!("smtp refused locally: invalid address");
            return Ok(Delivery::Rejected { code: 0 });
        };
        let Ok(mut socket) = ConnectionBuilder::new()
            .secure_transport(SecureTransport::On)
            .connect(smtp.host.clone(), smtp.port)
        else {
            console_warn!("smtp connect failed");
            return Ok(Delivery::Rejected { code: 0 });
        };
        let mut replies = Replies::default();
        let result = loop {
            let Some(code) = reply(&mut socket, &mut replies).await else {
                console_warn!("smtp no reply at {}", dialog.stage().name());
                break if dialog.committed() {
                    Err(worker::Error::RustError("smtp outcome unknown".into()))
                } else {
                    Ok(Delivery::Rejected { code: 0 })
                };
            };
            match dialog.on_reply(code) {
                Step::Send(bytes) => {
                    if write_all(&mut socket, &bytes).await.is_err() {
                        console_warn!("smtp write failed at {}", dialog.stage().name());
                        // Stage already moved: a failed body write is ambiguous only if it reached the server.
                        break if dialog.committed() {
                            Err(worker::Error::RustError("smtp outcome unknown".into()))
                        } else {
                            Ok(Delivery::Rejected { code: 0 })
                        };
                    }
                }
                Step::Accepted(quit) => {
                    let _ = write_all(&mut socket, &quit).await;
                    break Ok(Delivery::Accepted);
                }
                Step::Refused { stage, code } => {
                    console_warn!("smtp refused at {} with {code}", stage.name());
                    let _ = write_all(&mut socket, QUIT).await;
                    break Ok(Delivery::Rejected { code });
                }
            }
        };
        let _ = socket.close().await;
        result
    }

    async fn resend(
        key: &str,
        from: &str,
        to: &str,
        mail: &Mail,
        idempotency: Option<&str>,
    ) -> worker::Result<Delivery> {
        let mut headers = Vec::new();
        if let Some(value) = idempotency {
            headers.push(("Idempotency-Key", value));
        }
        let status = crate::notify::post(
            "https://api.resend.com/emails",
            "application/json",
            mail.payload(from, to).to_string(),
            Some(&format!("Bearer {key}")),
            &headers,
        )
        .await?
        .status_code();
        let delivery = resend_delivery(status, idempotency.is_some());
        match delivery {
            Delivery::Rejected { .. } => console_warn!("resend refused with {status}"),
            Delivery::Accepted if status == 409 => {
                console_warn!("resend already has this idempotency key (409), counted as sent")
            }
            Delivery::Accepted => {}
        }
        Ok(delivery)
    }

    /// `idempotency`: 같은 메일을 다시 보낼 때 같은 값(Resend `Idempotency-Key`). SMTP에는 쓰지 않는다.
    pub(crate) async fn send(
        transport: &Transport,
        to: &str,
        mail: &Mail,
        idempotency: Option<&str>,
    ) -> worker::Result<Delivery> {
        match transport {
            Transport::Smtp(s) => smtp(s, to, mail).await,
            Transport::Resend { key, from } => resend(key, from, to, mail, idempotency).await,
        }
    }

    pub(crate) fn configured(env: &worker::Env) -> Option<Transport> {
        transport(|name| crate::notify::setting(env, name))
    }
}

#[cfg(target_arch = "wasm32")]
pub(crate) use io::{configured, send};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn settings(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |name| map.get(name).cloned()
    }

    fn gmail() -> Smtp {
        match transport(settings(&[
            ("SMTP_USER", "sender@gmail.example"),
            ("SMTP_PASSWORD", "app-password-secret"),
        ])) {
            Some(Transport::Smtp(s)) => s,
            other => panic!("{other:?}"),
        }
    }

    fn mail() -> Mail {
        Mail {
            subject: "[쉽앤핑] 결제 기능 최근 30분 9건 중 9건이 실패했어요 — 확인해 주세요".into(),
            text: "결제 최근 30분 9건 중 9건이 실패했어요.\n.혼자 점으로 시작하는 줄".into(),
            html: "<html lang=\"ko\"><p>결제 &amp; 실패</p></html>".into(),
        }
    }

    #[test]
    fn resend_409_with_a_key_means_already_sent() {
        assert_eq!(resend_delivery(200, true), Delivery::Accepted);
        assert_eq!(resend_delivery(202, false), Delivery::Accepted);
        assert_eq!(resend_delivery(409, true), Delivery::Accepted);
        // 키 없이 받은 409, 그 밖의 거절은 그대로 실패.
        assert_eq!(
            resend_delivery(409, false),
            Delivery::Rejected { code: 409 }
        );
        assert_eq!(resend_delivery(422, true), Delivery::Rejected { code: 422 });
        assert_eq!(resend_delivery(429, true), Delivery::Rejected { code: 429 });
        assert_eq!(resend_delivery(500, true), Delivery::Rejected { code: 500 });
    }

    #[test]
    fn smtp_needs_both_user_and_password_otherwise_resend_stays() {
        let resend = [
            ("RESEND_API_KEY", "re_key"),
            ("MAIL_FROM", "onboarding@resend.dev"),
        ];
        assert!(matches!(
            transport(settings(&resend)),
            Some(Transport::Resend { .. })
        ));
        let mut half = resend.to_vec();
        half.push(("SMTP_USER", "sender@gmail.example"));
        assert!(matches!(
            transport(settings(&half)),
            Some(Transport::Resend { .. })
        ));
        half.push(("SMTP_PASSWORD", "  "));
        assert!(matches!(
            transport(settings(&half)),
            Some(Transport::Resend { .. })
        ));
        assert!(transport(settings(&[("RESEND_API_KEY", "re_key")])).is_none());
        assert!(transport(settings(&[])).is_none());
    }

    #[test]
    fn smtp_defaults_to_gmail_implicit_tls_and_the_login_as_sender() {
        let s = gmail();
        assert_eq!((s.host.as_str(), s.port), ("smtp.gmail.com", 465));
        assert_eq!(s.from, "sender@gmail.example");
        let custom = transport(settings(&[
            ("SMTP_USER", "u@example.com"),
            ("SMTP_PASSWORD", "p"),
            ("SMTP_HOST", "smtp.example.com"),
            ("SMTP_PORT", "2465"),
            ("MAIL_FROM", "쉽앤핑 <alerts@example.com>"),
            ("RESEND_API_KEY", "re_key"),
        ]));
        let Some(Transport::Smtp(s)) = custom else {
            panic!()
        };
        assert_eq!(
            (s.host.as_str(), s.port, s.from.as_str()),
            ("smtp.example.com", 2465, "alerts@example.com")
        );
    }

    #[test]
    fn resend_test_sender_and_bad_settings_do_not_reach_gmail() {
        let s = transport(settings(&[
            ("SMTP_USER", "sender@gmail.example"),
            ("SMTP_PASSWORD", "p"),
            ("MAIL_FROM", "onboarding@resend.dev"),
        ]));
        let Some(Transport::Smtp(s)) = s else {
            panic!()
        };
        assert_eq!(s.from, "sender@gmail.example");
        for port in ["0", "smtp", "70000"] {
            let t = transport(settings(&[
                ("SMTP_USER", "u@x.example"),
                ("SMTP_PASSWORD", "p"),
                ("SMTP_PORT", port),
            ]));
            assert!(t.is_none(), "{port}");
        }
        let injected = transport(settings(&[
            ("SMTP_USER", "u@x.example"),
            ("SMTP_PASSWORD", "p"),
            ("MAIL_FROM", "a@b.example>\r\nRCPT TO:<c@d.example"),
        ]));
        assert!(injected.is_none());
    }

    #[test]
    fn debug_output_never_shows_secrets() {
        let shown = format!("{:?}", Transport::Smtp(gmail()));
        assert!(!shown.contains("app-password-secret") && shown.contains("redacted"));
        let resend = transport(settings(&[
            ("RESEND_API_KEY", "re_secret"),
            ("MAIL_FROM", "a@b.example"),
        ]));
        assert!(!format!("{resend:?}").contains("re_secret"));
    }

    #[test]
    fn korean_headers_become_folded_utf8_encoded_words() {
        assert_eq!(encode_header("Hello"), "Hello");
        assert_eq!(encode_header(SENDER_NAME), "=?UTF-8?B?7Im97JWk7ZWR?=");
        let subject = encode_header(&mail().subject);
        let mut decoded = String::new();
        for line in subject.split("\r\n") {
            assert!(line.len() <= 76, "{line}");
            let word = line.trim_start();
            let inner = word
                .strip_prefix("=?UTF-8?B?")
                .unwrap()
                .strip_suffix("?=")
                .unwrap();
            decoded.push_str(std::str::from_utf8(&STANDARD.decode(inner).unwrap()).unwrap());
        }
        assert_eq!(decoded, mail().subject);
        assert!(!encode_header("a\r\nBcc: x@y.example").contains('\n'));
    }

    #[test]
    fn message_carries_the_same_text_and_html_as_resend() {
        let data = message(
            "sender@gmail.example",
            "member@example.com",
            &mail(),
            1_796_428_800_000,
            "abc123",
        );
        let (head, body) = data.split_once("\r\n\r\n").unwrap();
        assert!(head.contains("From: =?UTF-8?B?7Im97JWk7ZWR?= <sender@gmail.example>"));
        assert!(head.contains("To: <member@example.com>"));
        assert!(head.contains("Date: Sat, 05 Dec 2026 00:00:00 +0000"));
        assert!(head.contains("Message-ID: <abc123@gmail.example>"));
        assert!(
            head.contains("Content-Type: multipart/alternative; boundary=\"=_shipandping_abc123\"")
        );
        assert!(!data.contains("결제"), "bodies must be encoded");
        let parts: Vec<_> = body.split("--=_shipandping_abc123").collect();
        assert_eq!(parts.last().unwrap().trim(), "--");
        let decode = |part: &str| {
            let (_, b64) = part.split_once("\r\n\r\n").unwrap();
            for line in b64.trim().split("\r\n") {
                assert!(line.len() <= 76);
            }
            String::from_utf8(STANDARD.decode(b64.trim().replace("\r\n", "")).unwrap()).unwrap()
        };
        assert!(parts[1].contains("text/plain; charset=UTF-8"));
        assert_eq!(decode(parts[1]), mail().text);
        assert!(parts[2].contains("text/html; charset=UTF-8"));
        assert_eq!(decode(parts[2]), mail().html);
    }

    fn play(dialog: &mut Dialog, codes: &[u16]) -> Vec<Step> {
        codes.iter().map(|code| dialog.on_reply(*code)).collect()
    }

    #[test]
    fn smtp_conversation_with_a_fake_gmail() {
        let mut dialog = Dialog::new(
            &gmail(),
            "member@example.com",
            ".lead\r\nbody\r\n.dot".into(),
        )
        .unwrap();
        let steps = play(&mut dialog, &[220, 250, 235, 250, 250]);
        let sent: Vec<_> = steps
            .iter()
            .map(|s| match s {
                Step::Send(b) => String::from_utf8(b.clone()).unwrap(),
                other => panic!("{other:?}"),
            })
            .collect();
        let auth = STANDARD.encode("\0sender@gmail.example\0app-password-secret");
        assert_eq!(
            sent,
            [
                "EHLO shipandping\r\n".to_string(),
                format!("AUTH PLAIN {auth}\r\n"),
                "MAIL FROM:<sender@gmail.example>\r\n".into(),
                "RCPT TO:<member@example.com>\r\n".into(),
                "DATA\r\n".into(),
            ]
        );
        assert!(!dialog.committed());
        let Step::Send(body) = dialog.on_reply(354) else {
            panic!()
        };
        assert_eq!(body, b"..lead\r\nbody\r\n..dot\r\n.\r\n");
        assert!(dialog.committed());
        assert_eq!(dialog.on_reply(250), Step::Accepted(QUIT.to_vec()));
    }

    #[test]
    fn smtp_refusals_report_stage_and_code_only() {
        let mut bad_login = Dialog::new(&gmail(), "member@example.com", "x".into()).unwrap();
        let steps = play(&mut bad_login, &[220, 250, 535]);
        assert_eq!(
            steps[2],
            Step::Refused {
                stage: Stage::Auth,
                code: 535
            }
        );
        assert!(!bad_login.committed());
        let shown = format!("{:?}", steps[2]);
        assert!(!shown.contains("member@") && !shown.contains("app-password"));

        let mut daily_limit = Dialog::new(&gmail(), "member@example.com", "x".into()).unwrap();
        let steps = play(&mut daily_limit, &[220, 250, 235, 250, 250, 354, 550]);
        assert_eq!(
            steps[6],
            Step::Refused {
                stage: Stage::Body,
                code: 550
            }
        );

        let mut busy = Dialog::new(&gmail(), "member@example.com", "x".into()).unwrap();
        assert_eq!(
            busy.on_reply(421),
            Step::Refused {
                stage: Stage::Greeting,
                code: 421
            }
        );
    }

    #[test]
    fn unsafe_recipients_never_reach_the_command_line() {
        for to in [
            "a@b.example>\r\nRCPT TO:<c@d.example",
            "no-at-sign",
            "a b@c.example",
            "@x.example",
        ] {
            assert!(Dialog::new(&gmail(), to, "x".into()).is_none(), "{to}");
        }
    }

    #[test]
    fn replies_wait_for_the_last_line_of_multiline_answers() {
        let mut replies = Replies::default();
        replies.push(b"220 smtp.gmail.example ESMTP ready\r\n250-smtp.gmail.example at your service\r\n250-AUTH LOGIN PLAIN");
        assert_eq!(replies.next(), Some(Ok(220)));
        assert_eq!(replies.next(), None);
        replies.push(b" XOAUTH2\r\n250 SMTPUTF8\r\n");
        assert_eq!(replies.next(), Some(Ok(250)));
        assert_eq!(replies.next(), None);
        replies.push(b"235\n");
        assert_eq!(replies.next(), Some(Ok(235)));
        replies.push(b"HTTP/1.1 400 Bad Request\r\n");
        assert_eq!(replies.next(), Some(Err(())));
        let mut flood = Replies::default();
        flood.push(&vec![b'2'; MAX_REPLY_BYTES + 1]);
        assert_eq!(flood.next(), Some(Err(())));
    }
}
