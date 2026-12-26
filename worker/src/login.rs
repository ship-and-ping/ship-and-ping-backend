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

pub(crate) fn random_password() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEMBER: &str = "00000000-0000-4000-8000-000000000190";

    #[test]
    fn only_known_browser_names_leave_the_worker() {
        assert_eq!(super::browser("Chrome/1 Edg/1"), "Edge");
        assert_eq!(super::browser("sensitive personal value"), "기타 브라우저");
    }

    #[test]
    fn code_answers_map_to_one_next_step() {
        let uid = uuid::Uuid::parse_str(MEMBER).unwrap();
        assert_eq!(code_step(&json!({"member": MEMBER})), Some(CodeStep::Login(uid)));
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
