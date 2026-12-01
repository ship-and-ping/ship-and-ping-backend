use std::collections::HashMap;

/// 키 조회 결과. origins는 공개 키 앱이 '이 웹 주소에서 온 기록만 받기'를 켜고
/// 허용 출처를 하나 이상 적었을 때만 있다(정규화한 출처 목록).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct KeyAccess {
    pub(crate) app: String,
    pub(crate) origins: Option<Vec<String>>,
}

/// 출처를 scheme://host[:port]로 정규화한다(소문자·punycode·기본 포트 생략, 경로 무시).
/// https가 아니거나 읽을 수 없으면 None이다. www와 apex는 서로 다른 출처로 남긴다.
pub(crate) fn https_origin(value: &str) -> Option<String> {
    let url = url::Url::parse(value.trim()).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let origin = url.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// DB가 돌려준 허용 출처 목록을 정규화한다. 읽을 수 있는 출처가 하나도 없으면 검사를 끈다(None).
pub(crate) fn allowed_origins(list: Option<Vec<String>>) -> Option<Vec<String>> {
    let mut origins: Vec<String> = list?
        .iter()
        .filter_map(|o| https_origin(o.as_str()))
        .collect();
    origins.sort();
    origins.dedup();
    (!origins.is_empty()).then_some(origins)
}

/// 출처 제한을 켠 공개 키는 브라우저가 붙인 Origin이 허용 출처 중 하나일 때만 받는다.
/// Origin이 없거나 "null"·비-https(capacitor://, file:// 등)면 거절한다.
/// curl처럼 브라우저가 아닌 곳은 Origin을 꾸밀 수 있다(ADR 남은 위험).
pub(crate) fn origin_allowed(allowed: Option<&[String]>, request: Option<&str>) -> bool {
    match allowed {
        None => true,
        Some(allowed) => request
            .and_then(https_origin)
            .is_some_and(|origin| allowed.contains(&origin)),
    }
}

#[derive(Default)]
// These beta quotas live in one Worker isolate. A new or parallel isolate has fresh counters.
pub(crate) struct Limits {
    withdrawals: HashMap<uuid::Uuid, (u64, u8)>,
    keys: HashMap<String, (KeyAccess, u64)>,
    apps: HashMap<String, Usage>,
    misses: HashMap<String, u64>,
    miss_minute: u64,
    failures: u32,
    pending: u32,
    day: u64,
}
#[derive(Default)]
struct Usage {
    resource_minute: Option<u64>,
    minute: u64,
    recent: u32,
    total: u32,
}
impl Limits {
    pub(crate) fn allow_withdrawal(&mut self, member: uuid::Uuid, now: u64) -> bool {
        self.withdrawals.retain(|_, (until, _)| now < *until);
        let (_, count) = self.withdrawals.entry(member).or_insert((now + 30, 0));
        if *count >= 2 {
            return false;
        }
        *count += 1;
        true
    }
    fn roll_minute(&mut self, now: u64) {
        if self.miss_minute != now / 60 {
            self.miss_minute = now / 60;
            self.failures = 0;
            self.misses.retain(|_, expiry| now < *expiry);
        }
    }
    // Reserve before awaiting the RPC so concurrent cold keys cannot bypass the budget.
    pub(crate) fn begin_lookup(&mut self, hash: &str, now: u64) -> Result<bool, ()> {
        self.roll_minute(now);
        if self.failures + self.pending >= 100 {
            return Err(());
        }
        if self.misses.get(hash).is_some_and(|expiry| now < *expiry) {
            self.failures += 1;
            return Ok(false);
        }
        self.pending += 1;
        Ok(true)
    }
    pub(crate) fn finish_lookup(&mut self, hash: &str, missing: bool, now: u64) {
        self.pending -= 1;
        self.roll_minute(now);
        if missing {
            self.failures += 1;
            self.misses.insert(hash.into(), now + 60);
        }
    }
    pub(crate) fn cached(&self, hash: &str, now: u64) -> Option<KeyAccess> {
        self.keys
            .get(hash)
            .filter(|(_, expires)| now < *expires)
            .map(|(access, _)| access.clone())
    }
    pub(crate) fn remember(&mut self, hash: &str, access: KeyAccess, now: u64) {
        self.keys.retain(|_, (_, expires)| now < *expires);
        self.keys.insert(hash.into(), (access, now + 300));
    }
    #[cfg(test)]
    pub(crate) fn reserve(&mut self, app: &str, now: u64) -> Result<(), u64> {
        self.reserve_batch(app, now, false)
    }
    pub(crate) fn reserve_batch(
        &mut self,
        app: &str,
        now: u64,
        resource_only: bool,
    ) -> Result<(), u64> {
        if self.day != now / 86400 {
            self.apps.clear();
            self.day = now / 86400;
        }
        let usage = self.apps.entry(app.into()).or_default();
        if resource_only && usage.resource_minute != Some(now / 60) {
            usage.resource_minute = Some(now / 60);
            return Ok(());
        }
        if usage.minute != now / 60 {
            usage.minute = now / 60;
            usage.recent = 0;
        }
        if usage.total >= 2000 {
            return Err(86400 - now % 86400);
        }
        if usage.recent >= 20 {
            return Err(60 - now % 60);
        }
        usage.recent += 1;
        usage.total += 1;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn withdrawal_limit_allows_one_immediate_retry_per_member() {
        let mut limits = Limits::default();
        let member = uuid::Uuid::from_u128(1);
        assert!(limits.allow_withdrawal(member, 90));
        assert!(limits.allow_withdrawal(member, 90));
        assert!(!limits.allow_withdrawal(member, 119));
        assert!(limits.allow_withdrawal(uuid::Uuid::from_u128(2), 119));
        assert!(limits.allow_withdrawal(member, 120));
    }
    #[test]
    fn miss_cache_expires_and_concurrent_lookups_share_the_budget() {
        let mut state = Limits::default();
        assert_eq!(state.begin_lookup("missing", 59), Ok(true));
        state.finish_lookup("missing", true, 59);
        for _ in 1..100 {
            assert_eq!(state.begin_lookup("missing", 59), Ok(false));
        }
        assert_eq!(state.begin_lookup("other", 59), Err(()));
        assert_eq!(state.reserve("app", 59), Ok(()));
        assert_eq!(state.begin_lookup("missing", 118), Ok(false));
        assert_eq!(state.begin_lookup("missing", 119), Ok(true));
        for _ in 0..98 {
            assert_eq!(state.begin_lookup("pending", 119), Ok(true));
        }
        assert_eq!(state.begin_lookup("pending", 119), Err(()));
        state.finish_lookup("pending", false, 119);
        assert_eq!(state.begin_lookup("retry", 119), Ok(true));
    }
    #[test]
    fn lookup_expires_at_five_minutes() {
        let mut state = Limits::default();
        let access = KeyAccess {
            app: "app".into(),
            origins: Some(vec!["https://shop.test".into()]),
        };
        state.remember("hash", access.clone(), 50);
        assert_eq!(state.cached("hash", 349), Some(access));
        assert_eq!(state.cached("hash", 350), None);
    }
    #[test]
    fn https_origin_normalizes_scheme_host_and_port() {
        let shop = Some("https://shop.test");
        let cases = [
            ("https://Shop.Test/app?x=1#top", shop),
            ("HTTPS://SHOP.TEST", shop),
            ("https://shop.test:443/", shop),
            ("https://shop.test:8443", Some("https://shop.test:8443")),
            ("https://www.shop.test", Some("https://www.shop.test")),
            ("https://한글.test/", Some("https://xn--bj0bj06e.test")),
            // https가 아니거나 읽을 수 없으면 출처로 보지 않는다.
            ("http://shop.test", None),
            ("capacitor://localhost", None),
            ("file:///index.html", None),
            ("null", None),
            ("", None),
            ("not a url", None),
        ];
        for (value, origin) in cases {
            assert_eq!(https_origin(value).as_deref(), origin, "{value}");
        }
    }
    #[test]
    fn allowed_origins_turns_off_without_a_usable_origin() {
        assert_eq!(allowed_origins(None), None);
        assert_eq!(allowed_origins(Some(vec![])), None);
        assert_eq!(
            allowed_origins(Some(vec!["capacitor://localhost".into()])),
            None
        );
        let got = allowed_origins(Some(vec![
            "https://www.Shop.test".into(),
            "https://shop.test:443".into(),
            "https://shop.test".into(),
        ]));
        assert_eq!(got.unwrap(), ["https://shop.test", "https://www.shop.test"]);
    }
    #[test]
    fn locked_origins_admit_only_listed_origins() {
        assert!(origin_allowed(None, None));
        assert!(origin_allowed(None, Some("https://anywhere.test")));
        let list = ["https://shop.test", "https://www.shop.test"].map(String::from);
        let locked = Some(list.as_slice());
        assert!(origin_allowed(locked, Some("https://shop.test")));
        assert!(origin_allowed(locked, Some("https://SHOP.test")));
        assert!(origin_allowed(locked, Some("https://shop.test:443")));
        assert!(origin_allowed(locked, Some("https://www.shop.test")));
        assert!(!origin_allowed(locked, None));
        assert!(!origin_allowed(locked, Some("null")));
        assert!(!origin_allowed(locked, Some("http://shop.test")));
        assert!(!origin_allowed(locked, Some("https://shop.test:8443")));
        assert!(!origin_allowed(locked, Some("https://app.shop.test")));
        assert!(!origin_allowed(locked, Some("https://shop.test.evil.test")));
        assert!(!origin_allowed(locked, Some("capacitor://localhost")));
        assert!(!origin_allowed(locked, Some("http://localhost:5173")));
    }
    #[test]
    fn quota_resets_at_utc_boundaries() {
        let mut state = Limits::default();
        for minute in 0..100 {
            for _ in 0..20 {
                assert_eq!(state.reserve("a", minute * 60), Ok(()));
            }
            if minute < 99 {
                assert_eq!(state.reserve("a", minute * 60 + 59), Err(1));
            }
        }
        assert_eq!(state.reserve("a", 6000), Err(80400));
        assert_eq!(state.reserve_batch("a", 6000, true), Ok(()));
        assert_eq!(state.reserve_batch("a", 6000, true), Err(80400));
        assert_eq!(state.reserve("b", 6000), Ok(()));
        assert_eq!(state.reserve("a", 86400), Ok(()));
    }
}
