use super::{ApiError, Counts, MAX_BYTES, mask, require};
use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

fn encoded_text(s: &str) -> bool {
    s.len() >= 4
        && STANDARD_NO_PAD.decode(s).is_ok_and(|bytes| {
            bytes.iter().all(|b| (32..=126).contains(b))
                && (bytes.len() > 3
                    || bytes.iter().filter(|b| b.is_ascii_alphanumeric()).count() >= 2)
        })
}

fn label(value: &Value, max: usize) -> bool {
    let Some(s) = value.as_str() else {
        return false;
    };
    // Keep these word and credential rules in sync with private.profile_label.
    static WORD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:[가-힣]{1,16}|[A-Za-z][A-Za-z0-9]{0,14}|[0-9]{1,2}|C[+][+]|C#|[.]NET|[A-Za-z][A-Za-z0-9]{0,14}(?:[.][A-Za-z][A-Za-z0-9]{0,14})+)$").unwrap()
    });
    static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i-u)^(?:(?:bearer|basic)[- ]?[a-z0-9]{3}|[spr]k(?:-|live|test)[- ]?[a-z0-9]{4}|(?:glpat|xox[baprs]|githubpat|gh[pousr]|spsrv|sppub|sbsecret|apikey|accesstoken|password|akia|asia|aiza|eyj)[- ]?[a-z0-9]{8})").unwrap()
    });
    static PARTICLE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"([A-Za-z0-9+#])(?:에서|으로|에게|부터|까지|처럼|보다|를|을|이|가|은|는|와|과|로|에|의|도|만)([ -]|$)").unwrap()
    });
    if s.is_empty() || s.chars().count() > max || mask(s) != s {
        return false;
    }
    // Validate the original technology name, including all credential checks.
    let stemmed = PARTICLE.replace_all(s, "${1}${2}");
    let s = stemmed.as_ref();
    let compact = s.replace(' ', "");
    if mask(s) != s || mask(&compact) != compact || encoded_text(&compact) {
        return false;
    }
    let mut offset = 0;
    let mut short_run = 0;
    let mut digit_groups = 0;
    for word in s.split([' ', '-']) {
        let suffix = &s[offset..];
        if !WORD.is_match(word)
            || CREDENTIAL.is_match(&suffix.replace(' ', ""))
            || encoded_text(word)
        {
            return false;
        }
        // Consecutive small groups can be a single opaque token split for display.
        let has_digit = word.bytes().any(|b| b.is_ascii_digit());
        if !matches!(word, "IPv4" | "IPv6")
            && word.bytes().all(|b| b.is_ascii_alphanumeric())
            && (word.len() <= 5 || has_digit)
        {
            short_run += word.len();
            digit_groups += usize::from(has_digit);
            if short_run >= 16 || (short_run >= 12 && digit_groups >= 3) {
                return false;
            }
        } else {
            short_run = 0;
            digit_groups = 0;
        }
        let mut candidate = String::new();
        for fragment in suffix.split(' ') {
            if candidate.len() + fragment.len() >= 16
                || !fragment.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                break;
            }
            candidate.push_str(fragment);
            if encoded_text(&candidate) {
                return false;
            }
        }
        offset += word.len() + 1;
    }
    true
}

fn range(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().is_some_and(|n| (min..=max).contains(&n))
}

fn service(value: &Value) -> bool {
    let Some(s) = value.as_object() else {
        return false;
    };
    s.len() == 3
        && s.get("feature").is_some_and(|v| label(v, 40))
        && s.get("name").is_some_and(|v| label(v, 40))
        && matches!(
            s.get("kind").and_then(Value::as_str),
            Some("map" | "payment" | "ai" | "mail" | "storage" | "weather" | "other")
        )
}

pub fn profile(hash: &str, body: &[u8]) -> Result<(Vec<u8>, Counts), ApiError> {
    if body.len() > MAX_BYTES {
        return Err(ApiError::TooLarge);
    }
    let data: Value = serde_json::from_slice(body).map_err(|_| ApiError::Invalid)?;
    let fields = data.as_object().ok_or(ApiError::Invalid)?;
    require(!fields.is_empty())?;
    for (key, value) in fields {
        let valid = match key.as_str() {
            "language" | "framework" | "hosting" | "deploy" => label(value, 40),
            "rollback" => label(value, 80),
            "metrics" => label(value, 120),
            "plan" => matches!(value.as_str(), Some("free" | "paid" | "unknown")),
            "database" => matches!(
                value.as_str(),
                Some("postgres" | "mysql" | "sqlite" | "mongo" | "none" | "other")
            ),
            "cpu_cores" | "memory_gb" => range(value, 0.001, 65536.0),
            "services" => value
                .as_array()
                .is_some_and(|rows| rows.len() <= 40 && rows.iter().all(service)),
            _ => false,
        };
        if !valid {
            return Err(ApiError::InvalidProfileField(key.clone()));
        }
    }
    Ok((
        json!({"app_key_hash":hash,"profile":data})
            .to_string()
            .into_bytes(),
        Counts {
            accepted: 1,
            dropped: 0,
            ..Counts::default()
        },
    ))
}

pub fn filter_resources(data: &mut Value) -> Result<Vec<String>, ApiError> {
    let fields = data.as_object_mut().ok_or(ApiError::Invalid)?;
    let mut dropped = Vec::new();
    fields.retain(|key, value| {
        let valid = match key.as_str() {
            "process_cpu_pct" | "system_cpu_pct" | "steal_pct" | "mem_used_pct" => {
                range(value, 0.0, 100.0)
            }
            "gc_pause_ms" | "event_loop_lag_ms" => range(value, 0.0, 60_000.0),
            // Resident memory (RSS) of the app process in MB; 1 TB is far above any server.
            "process_mem_mb" => range(value, 0.0, 1_048_576.0),
            "oldest_in_flight_ms" => value.as_u64().is_some_and(|n| n <= 86_400_000),
            "process_started_at" => value
                .as_u64()
                .is_some_and(|n| (1_000_000_000..=4_102_444_800).contains(&n)),
            "in_flight" | "busy_threads" | "db_pool_in_use" | "db_pool_max" => {
                value.as_u64().is_some_and(|n| n <= 1_000_000)
            }
            _ => false,
        };
        if !valid {
            dropped.push(key.clone());
        }
        valid
    });
    if let (Some(used), Some(max)) = (fields.get("db_pool_in_use"), fields.get("db_pool_max"))
        && used.as_u64() > max.as_u64()
    {
        fields.remove("db_pool_in_use");
        dropped.push("db_pool_in_use".into());
    }
    dropped.sort();
    Ok(dropped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_validates_all_fields_before_storage() {
        for bad in [
            json!({"hosting":"https://example.org"}),
            json!({"framework":"x@example.org"}),
            json!({"metrics":"127.0.0.1"}),
            json!({"rollback":"postgres://a:b@db"}),
            json!({"language":"sp_srv_example"}),
            json!({"services":[{"kind":"ai","feature":"검색","name":"a","url":"x"}]}),
            json!({"framework":"x".repeat(41)}),
            json!({"cpu_cores":-1}),
            json!({"other":"x"}),
            json!({"services":[{"kind":"forecast","feature":"날씨","name":"Open Meteo"}]}),
        ] {
            assert!(profile("hash", &serde_json::to_vec(&bad).unwrap()).is_err());
        }
        // T107: the weather API in the Python trial had no kind to choose.
        let weather = json!({"services":[{"kind":"weather","feature":"날씨","name":"Open Meteo"}]});
        assert!(profile("hash", &serde_json::to_vec(&weather).unwrap()).is_ok());
        assert!(
            profile(
                "hash",
                br#"{"framework":"Next.js","plan":"free","memory_gb":0.5}"#
            )
            .is_ok()
        );
    }

    #[test]
    fn profile_display_text_rejects_credentials_and_accepts_product_names() {
        for bad in [
            "Bearer abc",
            "Use Be arer abc",
            "sk live example",
            "sk-demo",
            "s k - demo",
            "c2VjcmV0",
            "Use QUJD",
            "YW Jj ZG Vm",
            "Use YW Jj ZG Vm now",
            "%42earer",
            "Ｂｅａｒｅｒ abc",
            "abcdefghijklmnop",
            "abcd efgh ijkl mnop",
            "a8Kd 9fQ2 xL7p",
            "a8Kd f9Q2 xL7p",
            "a8KdR xL7pQ t4ZmN j6VaH",
            "a8KdR-xL7pQ-t4ZmN-j6VaH",
            "a8Kd bQzYp xL7p jmKt",
            "a8Kd bQzYp에서 xL7p jmKt",
            "QUJD에서",
            "ab12cd34ef56gh78",
        ] {
            for payload in [
                json!({"rollback":bad}),
                json!({"services":[{"kind":"map","feature":"지도","name":bad}]}),
            ] {
                assert!(
                    profile("hash", &serde_json::to_vec(&payload).unwrap()).is_err(),
                    "{bad}"
                );
            }
        }
        for good in [
            "Flask-SQLAlchemy",
            "flask-login",
            "PyTorch",
            "Grafana에서 서버 지표 확인",
            "JAR를 Spring으로 API가",
            "AWS EC2 IPv6 IMDSv2",
            "TensorFlow",
            "NestJS",
            "Socket.IO",
            "spring-boot-starter-web",
            "google-cloud-storage",
            "Django REST framework",
            "React",
            "React Native",
            "Angular",
            "Express",
            "Koa",
            "Fastify",
            "Hapi",
            "Svelte",
            "SvelteKit",
            "Astro",
            "Nuxt.js",
            "Vue.js",
            "Node.js",
            "ASP.NET",
            ".NET",
            "C#",
            "Laravel",
            "Symfony",
            "CakePHP",
            "Ruby on Rails",
            "Sinatra",
            "Hanami",
            "Spring Boot",
            "Micronaut",
            "Quarkus",
            "Hibernate",
            "MyBatis",
            "JUnit",
            "Mockito",
            "Log4j",
            "FastAPI",
            "Flask",
            "Pydantic",
            "SQLAlchemy",
            "Celery",
            "NumPy",
            "SciPy",
            "pandas",
            "Matplotlib",
            "scikit-learn",
            "Starlette",
            "Tornado",
            "Gin",
            "Echo",
            "Fiber",
            "Gorilla Mux",
            "Actix Web",
            "Axum",
            "Tokio",
            "Serde",
            "Diesel",
            "Prisma",
            "Sequelize",
            "TypeORM",
            "Jest",
            "Vitest",
            "Playwright",
            "Cypress",
            "Rollup",
            "Webpack",
            "Vite",
            "C++",
            "Next.js",
            "Spring 8",
            "이전 릴리스 다시 배포",
            "Check the server dashboard",
        ] {
            assert!(label(&json!(good), 80), "{good}");
        }
    }

    #[test]
    fn invalid_cpu_does_not_discard_in_flight() {
        let mut sample = json!({"process_cpu_pct": -1, "in_flight": 6});
        assert_eq!(
            filter_resources(&mut sample).unwrap(),
            vec!["process_cpu_pct"]
        );
        assert_eq!(sample, json!({"in_flight": 6}));
    }

    #[test]
    fn resources_accept_partial_numbers_and_enforce_bounds() {
        for mut good in [
            json!({}),
            json!({"process_cpu_pct":100,"gc_pause_ms":0}),
            json!({"process_started_at":1_796_000_000}),
            json!({"process_mem_mb":0}),
            json!({"process_mem_mb":512.5,"mem_used_pct":62}),
            json!({"process_mem_mb":1_048_576}),
        ] {
            assert!(filter_resources(&mut good).unwrap().is_empty());
        }
        for mut bad in [
            json!({"steal_pct":100.1}),
            json!({"mem_used_pct":-1}),
            json!({"process_mem_mb":-1}),
            json!({"process_mem_mb":1_048_576.5}),
            json!({"process_mem_mb":"512"}),
            json!({"gc_pause_ms":60001}),
            json!({"busy_threads":1.2}),
            json!({"process_started_at":1_796_000_000.5}),
            json!({"process_started_at":999_999_999}),
            json!({"process_started_at":4_102_444_801u64}),
            json!({"process_started_at":"1796000000"}),
            json!({"db_pool_in_use":3,"db_pool_max":2}),
            json!({"system_cpu_pct":"2"}),
            json!({"hostname":"server"}),
        ] {
            assert_eq!(filter_resources(&mut bad).unwrap().len(), 1);
        }
    }
}
