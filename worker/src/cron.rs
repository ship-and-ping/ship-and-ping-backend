#[cfg(target_arch = "wasm32")]
use crate::endpoint::Supabase;
#[cfg(target_arch = "wasm32")]
use worker::*;

const MAX_APPS_PER_TICK: usize = 23;

fn notification_limit(app_calls: usize) -> usize {
    // One RPC each for rotation, silence and queue claim. A single digest
    // row can need expansion, mail reservation, provider POST and completion.
    ((50 - 3 - app_calls) / 4).min(10)
}

fn scheduled_rpc(cron: &str) -> Option<&'static str> {
    match cron {
        "* * * * *" => Some("claim_evaluation_apps"),
        "15 0 * * *" => Some("cleanup_daily"),
        _ => None,
    }
}

#[cfg(target_arch = "wasm32")]
async fn evaluation_rpc<T: serde::de::DeserializeOwned>(
    db: &Supabase,
    rpc: &str,
    body: Vec<u8>,
) -> Option<T> {
    use futures_util::future::{Either, select};
    use std::time::Duration;

    let evaluate = async {
        let mut response = db.rpc(rpc, body).await.ok()?;
        response.json::<T>().await.ok()
    };
    let deadline = Delay::from(Duration::from_secs(10));
    match select(Box::pin(evaluate), Box::pin(deadline)).await {
        Either::Left((Some(value), _)) => Some(value),
        _ => {
            console_error!("Scheduled RPC {} failed or exceeded 10 seconds", rpc);
            None
        }
    }
}

#[cfg(target_arch = "wasm32")]
async fn evaluate_apps(db: &Supabase) -> usize {
    use futures_util::{StreamExt, stream};
    let Some(apps) = evaluation_rpc::<Vec<uuid::Uuid>>(
        db,
        "claim_evaluation_apps",
        serde_json::json!({"app_limit":MAX_APPS_PER_TICK})
            .to_string()
            .into_bytes(),
    )
    .await
    else {
        return 0;
    };
    let app_calls = apps.len().min(MAX_APPS_PER_TICK);
    stream::iter(apps.into_iter().take(app_calls))
        .for_each_concurrent(3, |app| async move {
            let body = serde_json::json!({"target_app":app})
                .to_string()
                .into_bytes();
            let _ = evaluation_rpc::<Vec<serde::de::IgnoredAny>>(db, "evaluate_app", body).await;
        })
        .await;
    app_calls
}

#[cfg(target_arch = "wasm32")]
#[event(scheduled)]
pub async fn scheduled(event: ScheduledEvent, env: Env, _ctx: ScheduleContext) {
    let Some(rpc) = scheduled_rpc(&event.cron()) else {
        return;
    };
    let Ok(Some(db)) = Supabase::configured(&env) else {
        console_error!(
            "Scheduled RPC {} skipped: missing database configuration",
            rpc
        );
        return;
    };
    if rpc == "claim_evaluation_apps" {
        let (app_calls, _) = futures_util::join!(
            evaluate_apps(&db),
            evaluation_rpc::<serde::de::IgnoredAny>(&db, "evaluate_silence", b"{}".to_vec())
        );
        if crate::notify::deliver(&db, &env, notification_limit(app_calls))
            .await
            .is_err()
        {
            console_error!("Notification delivery interrupted");
        }
    } else {
        for daily in [rpc, "rollup_server_hours"] {
            if db.rpc(daily, b"{}".to_vec()).await.is_err() {
                console_error!("Scheduled RPC {} failed", daily);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn every_claimed_notice_has_room_for_delivery_and_completion() {
        for apps in 0..=MAX_APPS_PER_TICK {
            let notices = notification_limit(apps);
            assert!(notices >= 6 && 3 + apps + 4 * notices <= 50);
        }
        assert_eq!(notification_limit(2), 10);
        assert_eq!(notification_limit(MAX_APPS_PER_TICK), 6);
    }

    #[test]
    fn production_requires_only_core_secrets() {
        let config: toml::Table = toml::from_str(include_str!("../wrangler.toml")).unwrap();
        let mut required: Vec<_> = config["env"]["production"]["secrets"]["required"]
            .as_array()
            .unwrap()
            .iter()
            .map(|name| name.as_str().unwrap())
            .collect();
        required.sort_unstable();
        // Mail works with either SMTP_USER+SMTP_PASSWORD or RESEND_API_KEY+MAIL_FROM (src/mail.rs),
        // so neither pair may block a deploy.
        assert_eq!(
            required,
            ["SUPABASE_SECRET_KEY", "SUPABASE_URL", "WEB_ORIGIN"]
        );
    }

    #[test]
    fn configured_schedules_dispatch_the_expected_rpcs() {
        let config: toml::Table = toml::from_str(include_str!("../wrangler.toml")).unwrap();
        // T146: the runner expression is read from INVESTIGATE_CRON (src/investigate/index.js),
        // so changing or reverting it there and in wrangler.toml needs no edit here.
        let runner = include_str!("investigate/index.js")
            .lines()
            .find_map(|line| line.strip_prefix("export const INVESTIGATE_CRON = \""))
            .and_then(|rest| rest.strip_suffix("\";"))
            .expect("INVESTIGATE_CRON in src/investigate/index.js");
        assert!(["*/1 * * * *", "*/2 * * * *"].contains(&runner));
        for triggers in [
            &config["triggers"],
            &config["env"]["production"]["triggers"],
        ] {
            let crons = triggers["crons"].as_array().unwrap();
            assert_eq!(crons.len(), 3);
            // The AI investigation schedule is handled in JS (src/entry.js) and never by Rust.
            // T144 runs it every minute as "*/1 * * * *" (CRON_INTERVAL_MS 60s), spelled apart from the
            // evaluation's "* * * * *" so the two stay separate triggers. This test also accepts the
            // earlier "*/2" so a revert edits only INVESTIGATE_CRON and wrangler.toml (T146).
            assert!(crons.iter().any(|value| value.as_str() == Some(runner)));
            // Of "*/1" and "*/2", the one not in use must not be left behind.
            for previous in ["*/1 * * * *", "*/2 * * * *"] {
                if previous != runner {
                    assert!(!crons.iter().any(|value| value.as_str() == Some(previous)));
                }
            }
            assert_eq!(scheduled_rpc(runner), None);
            let routes: BTreeMap<_, _> = crons
                .iter()
                .map(|value| value.as_str().unwrap())
                .filter(|cron| *cron != runner)
                .map(|cron| (cron, scheduled_rpc(cron).unwrap()))
                .collect();
            assert_eq!(
                routes,
                BTreeMap::from([
                    ("* * * * *", "claim_evaluation_apps"),
                    ("15 0 * * *", "cleanup_daily")
                ])
            );
        }
        assert_eq!(scheduled_rpc("0 * * * *"), None);
    }
}
