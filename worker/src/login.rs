use serde_json::{Value, json};

pub(crate) fn browser(agent: &str) -> &'static str {
    for (marker, name) in [
        ("Edg", "Edge"),
        ("Firefox", "Firefox"),
        ("Chrome", "Chrome"),
        ("Safari", "Safari"),
    ] {
        if agent.contains(marker) {
            return name;
        }
    }
    "기타 브라우저"
}

/// 접속 주소 제한에 쓸 묶음(T194). IPv4는 주소 하나, IPv6는 한 회선이 받는 /64 접두로 묶는다.
/// ::ffff:로 감싼 IPv4는 IPv4로 본다. 읽을 수 없는 값은 모두 빈 값 하나로 모은다.
pub(crate) fn ip_group(raw: &str) -> String {
    match raw.trim().parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => v4.to_string(),
        Ok(std::net::IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
        Err(_) => String::new(),
    }
}

/// 메일 6자리 코드를 맞힌 뒤 할 일(T190).
#[derive(Debug, PartialEq)]
pub(crate) enum CodeStep {
    /// 확인된 회원 로그인
    Login(uuid::Uuid),
    /// 확인을 마치지 않은 계정을 확인하고 로그인
    Confirm(uuid::Uuid),
    /// 새 계정을 만들고 로그인
    Create,
}

/// consume_login_code의 답을 다음 할 일로. 모르는 모양이면 거절한다.
pub(crate) fn code_step(answer: &Value) -> Option<CodeStep> {
    if answer["create"] == true {
        return Some(CodeStep::Create);
    }
    let uid = uuid::Uuid::parse_str(answer["member"].as_str()?).ok()?;
    Some(if answer["confirm"] == true {
        CodeStep::Confirm(uid)
    } else {
        CodeStep::Login(uid)
    })
}

/// 코드로 만든 계정은 메일 확인을 마친 상태로 시작하고 비밀번호가 없다.
pub(crate) fn create_account_body(email: &str) -> Value {
    json!({"email":email,"email_confirm":true,"user_metadata":{"ship_ping_password_set":false}})
}

/// 확인을 마치지 않은 계정의 비밀번호는 메일 주인이 아닌 사람이 정했을 수 있어 임의 값으로 바꾼다.
pub(crate) fn confirm_account_body(password: &str) -> Value {
    json!({"email_confirm":true,"password":password,"user_metadata":{"ship_ping_password_set":false}})
}

/// 메일 주소 해시. 코드 proof처럼 Worker 비밀 키를 섞어, DB만 보고는 주소를 맞춰 볼 수 없게 한다.
pub(crate) fn email_hash(secret: &str, email: &str) -> String {
    let address = email.trim().to_lowercase();
    crate::ingest::key_hash(&format!("T190/signup/{secret}/{address}"))
}

/// issue_login_code가 새 주소 전체 하루 한도를 다 썼다고 알렸는지.
pub(crate) fn signup_quota_full(answer: &Value) -> bool {
    answer["limited"] == "signup-daily"
}

/// 코드를 맞힌 뒤 부를 Admin API. 확인된 회원 로그인은 부를 것이 없다.
#[derive(Debug, PartialEq)]
pub(crate) struct AdminCall {
    pub put: bool,
    pub path: String,
    pub body: Value,
}

pub(crate) fn admin_call(step: &CodeStep, email: &str, password: &str) -> Option<AdminCall> {
    match step {
        CodeStep::Login(_) => None,
        CodeStep::Create => Some(AdminCall {
            put: false,
            path: "/auth/v1/admin/users".into(),
            body: create_account_body(email),
        }),
        CodeStep::Confirm(uid) => Some(AdminCall {
            put: true,
            path: format!("/auth/v1/admin/users/{uid}"),
            body: confirm_account_body(password),
        }),
    }
}

/// Admin API 답에서 로그인할 계정을 고른다. 200이 아니거나 id가 맞지 않으면 None.
/// Login은 부르지 않으므로 답을 보지 않는다.
pub(crate) fn account_after(step: &CodeStep, status: u16, body: &Value) -> Option<uuid::Uuid> {
    let answered = || {
        if status != 200 {
            return None;
        }
        uuid::Uuid::parse_str(body["id"].as_str()?).ok()
    };
    match step {
        CodeStep::Login(uid) => Some(*uid),
        CodeStep::Create => answered(),
        CodeStep::Confirm(uid) => answered().filter(|id| id == uid),
    }
}

/// generate_link 답에서 일회용 값을 꺼낸다. 다른 계정의 답이면 쓰지 않는다.
pub(crate) fn recovery_token(uid: &uuid::Uuid, status: u16, body: &Value) -> Option<String> {
    if status != 200 || body["id"].as_str() != Some(&uid.to_string()) {
        return None;
    }
    body["hashed_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// 코드를 맞힌 뒤 계정 단계에서 실패했을 때 웹에 줄 이유. 틀림(403)과 다른 503으로 보낸다.
/// 가입 코드는 다시 열려 같은 코드로, 회원 코드는 이미 지워져 새 코드로 다시 해야 한다.
pub(crate) fn retry_reason(reopened: bool) -> &'static str {
    if reopened {
        "retry same code"
    } else {
        "request a new code"
    }
}

pub(crate) fn random_password() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEMBER: &str = "00000000-0000-4000-8000-000000000190";
    const OTHER: &str = "00000000-0000-4000-8000-000000000191";
    const MAIL: &str = "a@b.invalid";

    #[test]
    fn only_known_browser_names_leave_the_worker() {
        assert_eq!(super::browser("Chrome/1 Edg/1"), "Edge");
        assert_eq!(super::browser("sensitive personal value"), "기타 브라우저");
    }

    #[test]
    fn code_answers_map_to_one_next_step() {
        let uid = uuid::Uuid::parse_str(MEMBER).unwrap();
        assert_eq!(
            code_step(&json!({"member": MEMBER})),
            Some(CodeStep::Login(uid))
        );
        assert_eq!(
            code_step(&json!({"member": MEMBER, "confirm": true})),
            Some(CodeStep::Confirm(uid))
        );
        assert_eq!(code_step(&json!({"create": true})), Some(CodeStep::Create));
    }

    #[test]
    fn refused_or_odd_answers_never_log_in() {
        for answer in [
            Value::Null,
            json!({}),
            json!({"member": "not-a-uuid"}),
            json!({"member": 190}),
            json!({"create": "yes"}),
        ] {
            assert_eq!(code_step(&answer), None, "{answer}");
        }
    }

    #[test]
    fn new_accounts_start_confirmed_without_a_password() {
        let body = create_account_body("new@example.invalid");
        assert_eq!(body["email"], "new@example.invalid");
        assert_eq!(body["email_confirm"], true);
        assert_eq!(body["user_metadata"]["ship_ping_password_set"], false);
        assert!(body.get("password").is_none());
    }

    #[test]
    fn email_hash_mixes_the_secret_and_ignores_case() {
        let first = email_hash("secret-a", " New@Example.invalid ");
        assert_eq!(first, email_hash("secret-a", "new@example.invalid"));
        assert_ne!(first, email_hash("secret-b", "new@example.invalid"));
        assert_eq!(first.len(), 64);
        assert!(!first.contains("new"));
    }

    #[test]
    fn only_the_signup_daily_answer_means_the_quota_is_full() {
        assert!(signup_quota_full(&json!({"limited": "signup-daily"})));
        let receipt = json!({"receipt": MEMBER});
        for answer in [Value::Null, receipt, json!({"limited": true})] {
            assert!(!signup_quota_full(&answer), "{answer}");
        }
    }

    #[test]
    fn each_step_picks_its_admin_call() {
        let uid = uuid::Uuid::parse_str(MEMBER).unwrap();
        assert_eq!(admin_call(&CodeStep::Login(uid), MAIL, "pw"), None);
        let create = admin_call(&CodeStep::Create, MAIL, "pw").unwrap();
        assert!(!create.put);
        assert_eq!(create.path, "/auth/v1/admin/users");
        assert_eq!(create.body, create_account_body(MAIL));
        let confirm = admin_call(&CodeStep::Confirm(uid), MAIL, "pw").unwrap();
        assert!(confirm.put);
        assert_eq!(confirm.path, format!("/auth/v1/admin/users/{MEMBER}"));
        assert_eq!(confirm.body, confirm_account_body("pw"));
    }

    #[test]
    fn admin_answers_need_200_and_the_right_id() {
        let uid = uuid::Uuid::parse_str(MEMBER).unwrap();
        let ok = json!({"id": MEMBER});
        assert_eq!(account_after(&CodeStep::Create, 200, &ok), Some(uid));
        assert_eq!(account_after(&CodeStep::Create, 422, &ok), None);
        assert_eq!(account_after(&CodeStep::Create, 200, &json!({})), None);
        assert_eq!(account_after(&CodeStep::Confirm(uid), 200, &ok), Some(uid));
        let odd = json!({"id": OTHER});
        assert_eq!(account_after(&CodeStep::Confirm(uid), 200, &odd), None);
        assert_eq!(account_after(&CodeStep::Confirm(uid), 403, &ok), None);
        assert_eq!(
            account_after(&CodeStep::Login(uid), 0, &Value::Null),
            Some(uid)
        );
    }

    #[test]
    fn recovery_token_belongs_to_the_account() {
        let uid = uuid::Uuid::parse_str(MEMBER).unwrap();
        let grant = json!({"id": MEMBER, "hashed_token": "t"});
        assert_eq!(recovery_token(&uid, 200, &grant), Some("t".into()));
        assert_eq!(recovery_token(&uid, 500, &grant), None);
        let stranger = json!({"id": OTHER, "hashed_token": "t"});
        assert_eq!(recovery_token(&uid, 200, &stranger), None);
        let empty = json!({"id": MEMBER, "hashed_token": ""});
        assert_eq!(recovery_token(&uid, 200, &empty), None);
    }

    #[test]
    fn ipv4_stays_one_address() {
        assert_eq!(ip_group("203.0.113.7"), "203.0.113.7");
        assert_eq!(ip_group(" 203.0.113.7 "), "203.0.113.7");
        assert_ne!(ip_group("203.0.113.7"), ip_group("203.0.113.8"));
    }

    #[test]
    fn ipv6_full_and_short_forms_share_one_64_group() {
        let full = ip_group("2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd");
        assert_eq!(full, "2001:db8:1:2::/64");
        assert_eq!(ip_group("2001:db8:1:2::1"), full);
        assert_eq!(ip_group("2001:DB8:1:2:ffff::"), full);
        assert_eq!(ip_group("2001:db8::1"), "2001:db8:0:0::/64");
        assert_ne!(ip_group("2001:db8:1:3::1"), full);
        assert_eq!(ip_group("::1"), "0:0:0:0::/64");
    }

    #[test]
    fn mapped_ipv4_counts_as_ipv4() {
        assert_eq!(ip_group("::ffff:203.0.113.7"), "203.0.113.7");
        assert_eq!(ip_group("::ffff:cb00:7107"), "203.0.113.7");
    }

    #[test]
    fn unreadable_values_fall_into_one_empty_group() {
        for raw in [
            "",
            "   ",
            "not an ip",
            "203.0.113.7, 198.51.100.1",
            "203.0.113.256",
            "2001:db8::1%eth0",
            "[2001:db8::1]",
            "2001:db8::1/64",
        ] {
            assert_eq!(ip_group(raw), "", "{raw}");
        }
    }

    #[test]
    fn addresses_with_a_port_fall_into_the_empty_group() {
        // T196: CF-Connecting-IP에는 포트가 오지 않는다. 그래도 포트가 붙어 오면 주소 묶음을 따로 만들지 않고
        // 읽을 수 없는 값과 같은 빈 묶음 하나로 간다. 포트를 바꿔 가며 새 묶음을 얻을 수 없다.
        for raw in [
            "1.2.3.4:5678",
            "1.2.3.4:1",
            "[2001:db8::1]:443",
            "[::ffff:1.2.3.4]:80",
        ] {
            assert_eq!(ip_group(raw), "", "{raw}");
        }
        assert_eq!(ip_group("1.2.3.4:5678"), ip_group("1.2.3.4:5679"));
    }

    #[test]
    fn account_failures_say_whether_the_same_code_works() {
        assert_eq!(retry_reason(true), "retry same code");
        assert_eq!(retry_reason(false), "request a new code");
    }

    #[test]
    fn confirming_an_unfinished_signup_replaces_its_password() {
        let first = random_password().unwrap();
        let second = random_password().unwrap();
        assert_eq!(first.len(), 64);
        assert_ne!(first, second);
        let body = confirm_account_body(&first);
        assert_eq!(body["email_confirm"], true);
        assert_eq!(body["password"], first.as_str());
        assert_eq!(body["user_metadata"]["ship_ping_password_set"], false);
    }
}
