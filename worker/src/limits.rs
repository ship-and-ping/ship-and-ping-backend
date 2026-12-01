use std::collections::HashMap;

/// 키 조회 결과. origin은 공개 키 앱에 웹 주소가 등록돼 있을 때만 있다.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct KeyAccess {
    pub(crate) app: String,
    pub(crate) origin: Option<String>,
}

/// 앱에 등록한 웹 주소의 출처(scheme://host[:port], 기본 포트 생략·소문자·punycode).
/// 주소가 없거나 읽을 수 없으면 None이고, 그때는 지금처럼 출처를 보지 않는다.
pub(crate) fn app_origin(url: Option<&str>) -> Option<String> {
    let origin = url::Url::parse(url?.trim()).ok()?.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// 출처가 정해진 공개 키는 브라우저가 붙인 Origin이 그 출처와 같을 때만 받는다.
/// Origin이 없거나 "null"이면 거절한다. curl처럼 브라우저가 아닌 곳은 Origin을 꾸밀 수 있다(ADR 남은 위험).
pub(crate) fn origin_allowed(expected: Option<&str>, request: Option<&str>) -> bool {
    match expected {
        None => true,
        Some(expected) => request.is_some_and(|origin| origin.eq_ignore_ascii_case(expected)),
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
            origin: Some("https://shop.test".into()),
        };
        state.remember("hash", access.clone(), 50);
        assert_eq!(state.cached("hash", 349), Some(access));
        assert_eq!(state.cached("hash", 350), None);
    }
    #[test]
    fn app_origin_reads_the_registered_web_address() {
        let shop = Some("https://shop.test");
        let cases = [
            ("https://Shop.Test/app?x=1#top", shop),
            ("https://shop.test:443/", shop),
            ("https://shop.test:8443", Some("https://shop.test:8443")),
            ("https://한글.test/", Some("https://xn--bj0bj06e.test")),
            // 읽을 수 없는 주소는 지금처럼 출처를 보지 않는다.
            ("", None),
            ("not a url", None),
        ];
        for (url, origin) in cases {
            assert_eq!(app_origin(Some(url)).as_deref(), origin, "{url}");
        }
        assert_eq!(app_origin(None), None);
    }
    #[test]
    fn pinned_origin_admits_only_that_origin() {
        assert!(origin_allowed(None, None));
        assert!(origin_allowed(None, Some("https://anywhere.test")));
        let pinned = Some("https://shop.test");
        assert!(origin_allowed(pinned, Some("https://shop.test")));
        assert!(origin_allowed(pinned, Some("https://SHOP.test")));
        assert!(!origin_allowed(pinned, None));
        assert!(!origin_allowed(pinned, Some("null")));
        assert!(!origin_allowed(pinned, Some("http://shop.test")));
        assert!(!origin_allowed(pinned, Some("https://shop.test.evil.test")));
        assert!(!origin_allowed(pinned, Some("https://evil.test")));
        assert!(!origin_allowed(pinned, Some("http://localhost:5173")));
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
