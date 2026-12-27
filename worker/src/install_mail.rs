use super::{Supabase, error};
use crate::ingest::key_hash;
use crate::login::{
    CodeStep, account_after, admin_call, code_step, email_hash, ip_group, random_password,
    recovery_token, retry_reason, signup_quota_full,
};
use crate::mail::{Delivery, Transport, configured, send};
use crate::notify::{Mail, install_mail, login_code_mail, setting};
use futures_util::StreamExt;
use serde_json::{Value, json};
use worker::*;

pub(super) async fn route(req: Request, env: &Env, ctx: Context) -> Result<Response> {
    let Some(origin) = setting(env, "WEB_ORIGIN") else {
        return error(503, "mail unavailable");
    };
    if req.headers().get("Origin")?.as_deref() != Some(&origin) {
        return error(403, "origin denied");
    }
    let mut response = match req.method() {
        Method::Options => Response::empty()?.with_status(204),
        Method::Post => match handle(req, env, &origin, ctx).await {
            Ok(response) => response,
            Err(_) => error(503, "mail unavailable")?,
        },
        _ => error(405, "invalid method")?,
    };
    let headers = response.headers_mut();
    headers.set("Access-Control-Allow-Origin", &origin)?;
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS")?;
    headers.set(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type",
    )?;
    headers.set("Cache-Control", "no-store")?;
    headers.set("Vary", "Origin")?;
    Ok(response)
}

#[derive(serde::Deserialize)]
struct Reservation {
    receipt: uuid::Uuid,
    email: String,
}

async fn rpc(db: &Supabase, name: &str, args: Value) -> Result<Response> {
    db.rpc(name, args.to_string().into_bytes())
        .await
        .map_err(|_| Error::RustError("storage unavailable".into()))
}

async fn deliver(
    db: &Supabase,
    reservation: Reservation,
    transport: &Transport,
    mail: Mail,
) -> Result<bool> {
    // A lost response is ambiguous. Only release when the provider actually rejects the send.
    if send(transport, &reservation.email, &mail, None).await? == Delivery::Accepted {
        return Ok(true);
    }
    rpc(
        db,
        "release_install_mail",
        json!({"p_receipt":reservation.receipt}),
    )
    .await?;
    Ok(false)
}

async fn handle(mut req: Request, env: &Env, origin: &str, ctx: Context) -> Result<Response> {
    let (Ok(Some(db)), Some(transport)) = (Supabase::configured(env), configured(env)) else {
        return error(503, "mail unavailable");
    };
    if req.path() == "/v1/install-mail" {
        let Some(auth) = req
            .headers()
            .get("Authorization")?
            .filter(|s| s.starts_with("Bearer "))
        else {
            return error(401, "login required");
        };
        let Some(mail) = install_mail(origin) else {
            return error(503, "mail unavailable");
        };
        let mut identity = db
            .account_request(Method::Get, "/auth/v1/user", Some(&auth))
            .await?;
        if identity.status_code() != 200 {
            return error(401, "login required");
        }
        let member = identity.json::<Value>().await?;
        let Some(uid) = member["id"].as_str() else {
            return error(401, "login required");
        };
        let mut result = rpc(&db, "reserve_install_mail", json!({"p_member":uid})).await?;
        let Some(reservation) = result.json::<Option<Reservation>>().await? else {
            return error(429, "mail limit reached");
        };
        return if deliver(&db, reservation, &transport, mail).await? {
            Ok(Response::empty()?.with_status(204))
        } else {
            error(503, "mail unavailable")
        };
    }
    // T194: IPv6는 /64 묶음으로 세어 주소를 바꿔 가며 한도를 피하지 못하게 한다.
    let ip = key_hash(&ip_group(
        &req.headers().get("CF-Connecting-IP")?.unwrap_or_default(),
    ));
    let mut bytes = Vec::new();
    let Ok(mut stream) = req.stream() else {
        return error(400, "invalid request");
    };
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if bytes.len() + chunk.len() > 1024 {
            return error(413, "request too large");
        }
        bytes.extend_from_slice(&chunk);
    }
    let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
        return error(400, "invalid request");
    };
    let email = body["email"].as_str().unwrap_or("").trim().to_lowercase();
    if !email.contains('@') || email.len() > 254 {
        return error(400, "invalid email");
    }
    if req.path() == "/v1/install-code" {
        // The HTTP response never awaits account lookup, throttling or SMTP.
        ctx.wait_until(async move {
            if issue(&db, &transport, &email, &ip).await.is_err() {
                console_warn!("install code delivery unavailable");
            }
        });
        return Ok(Response::empty()?.with_status(202));
    }
    let code = body["code"].as_str().unwrap_or("");
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return error(400, "invalid code");
    }
    // T190 수정: 주소 해시는 Worker 비밀 키를 섞어 여기서 만든다.
    let tag = email_hash(&db.key, &email);
    let checked = proof(&db, &email, code);
    let mut result = rpc(
        &db,
        "consume_login_code",
        json!({"p_ip":ip,"p_email":email,"p_email_hash":tag,"p_proof":checked}),
    )
    .await?;
    let Some(step) = code_step(&result.json::<Value>().await?) else {
        return error(403, "invalid or expired code");
    };
    if let Ok(Some(hash)) = sign_in(&db, &email, &step).await {
        return Response::from_json(&json!({"token_hash":hash}));
    }
    // 코드는 맞았으니 틀림(403)과 나눈다. 가입 코드는 다시 열어 잠시 뒤 같은 코드로 하게 한다.
    let args = json!({"p_email_hash":tag,"p_proof":checked});
    let reopened = match rpc(&db, "reopen_login_code", args).await {
        Ok(mut answer) => answer.json::<bool>().await.unwrap_or(false),
        Err(_) => false,
    };
    error(503, retry_reason(reopened))
}

/// 코드를 맞힌 뒤 계정을 만들거나 확인하고 로그인 일회용 값을 받는다. 어느 단계든 실패하면 None.
/// 판단은 login.rs의 순수 함수가 하고, 여기서는 Admin API만 부른다.
async fn sign_in(db: &Supabase, email: &str, step: &CodeStep) -> Result<Option<String>> {
    // 확인을 마치지 않은 계정의 비밀번호는 메일 주인이 아닌 사람이 정했을 수 있어 임의 값으로 바꾼다.
    let Some(password) = random_password() else {
        return Ok(None);
    };
    let uid = match admin_call(step, email, &password) {
        None => account_after(step, 0, &Value::Null),
        Some(call) => {
            let method = if call.put { Method::Put } else { Method::Post };
            let mut answer = admin(db, method, &call.path, call.body).await?;
            let status = answer.status_code();
            let body = answer.json::<Value>().await.unwrap_or(Value::Null);
            account_after(step, status, &body)
        }
    };
    let Some(uid) = uid else {
        return Ok(None);
    };
    // Recovery generation requires an existing account, including if it was deleted between calls.
    // Supabase accepts this one-time hash via verifyOtp(type=email) and issues an OTP session.
    let mut reply = admin(
        db,
        Method::Post,
        "/auth/v1/admin/generate_link",
        json!({"email":email,"type":"recovery"}),
    )
    .await?;
    let status = reply.status_code();
    let grant = reply.json::<Value>().await.unwrap_or(Value::Null);
    Ok(recovery_token(&uid, status, &grant))
}

async fn admin(db: &Supabase, method: Method, path: &str, body: Value) -> Result<Response> {
    let headers = Headers::new();
    headers.set("apikey", &db.key)?;
    headers.set("Content-Type", "application/json")?;
    let mut init = RequestInit::new();
    init.with_method(method)
        .with_headers(headers)
        .with_redirect(RequestRedirect::Manual)
        .with_body(Some(body.to_string().into()));
    let url = format!("{}{path}", db.url.trim_end_matches('/'));
    Fetch::Request(Request::new_with_init(&url, &init)?)
        .send()
        .await
}

fn proof(db: &Supabase, email: &str, code: &str) -> String {
    key_hash(&format!("T61/login-code/{}/{email}/{code}", db.key))
}

async fn issue(db: &Supabase, transport: &Transport, email: &str, ip: &str) -> Result<()> {
    let code = loop {
        let mut bytes = [0u8; 4];
        getrandom::getrandom(&mut bytes)
            .map_err(|_| Error::RustError("entropy unavailable".into()))?;
        let n = u32::from_be_bytes(bytes);
        if n < 4_294_000_000 {
            break n % 1_000_000;
        }
    };
    let checked = proof(db, email, &format!("{code:06}"));
    let tag = email_hash(&db.key, email);
    let mut result = rpc(
        db,
        "issue_login_code",
        json!({"p_email":email,"p_email_hash":tag,"p_ip":ip,"p_proof":checked}),
    )
    .await?;
    let answer = result.json::<Value>().await?;
    if signup_quota_full(&answer) {
        // 운영자 알림 경로가 아직 없어 Worker 로그에 고정 문구로 남긴다. 주소·접속 주소는 넣지 않는다.
        console_error!("signup code daily quota reached");
        return Ok(());
    }
    if let Ok(ticket) = serde_json::from_value::<Reservation>(answer) {
        deliver(db, ticket, transport, login_code_mail(code)).await?;
    }
    Ok(())
}
