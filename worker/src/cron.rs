#[cfg(target_arch = "wasm32")]
use crate::endpoint::Supabase;
#[cfg(target_arch = "wasm32")]
use worker::*;

fn scheduled_rpc(cron: &str) -> Option<&'static str> {
    match cron {
        "* * * * *" => Some("evaluation_app_ids"),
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
async fn evaluate_apps(db: &Supabase) {
    use futures_util::{StreamExt, stream};
    let Some(apps) =
        evaluation_rpc::<Vec<uuid::Uuid>>(db, "evaluation_app_ids", b"{}".to_vec()).await
    else {
        return;
    };
    stream::iter(apps)
        .for_each_concurrent(3, |app| async move {
            let body = serde_json::json!({"target_app":app})
                .to_string()
                .into_bytes();
            let _ = evaluation_rpc::<Vec<serde::de::IgnoredAny>>(db, "evaluate_app", body).await;
        })
        .await;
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
    if rpc == "evaluation_app_ids" {
        let _ = futures_util::join!(
            evaluate_apps(&db),
            evaluation_rpc::<serde::de::IgnoredAny>(&db, "evaluate_silence", b"{}".to_vec())
        );
        if crate::notify::deliver(&db, &env).await.is_err() {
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
    fn production_requires_only_core_secrets() {
        let config: toml::Table = toml::from_str(include_str!("../wrangler.toml")).unwrap();
        let mut required: Vec<_> = config["env"]["production"]["secrets"]["required"]
            .as_array()
            .unwrap()
            .iter()
            .map(|name| name.as_str().unwrap())
            .collect();
        required.sort_unstable();
        assert_eq!(
            required,
            [
                "MAIL_FROM",
                "RESEND_API_KEY",
                "SUPABASE_SECRET_KEY",
                "SUPABASE_URL",
                "WEB_ORIGIN"
            ]
        );
    }

    #[test]
    fn configured_schedules_dispatch_the_expected_rpcs() {
        let config: toml::Table = toml::from_str(include_str!("../wrangler.toml")).unwrap();
        for triggers in [
            &config["triggers"],
            &config["env"]["production"]["triggers"],
        ] {
            let crons = triggers["crons"].as_array().unwrap();
            assert_eq!(crons.len(), 2);
            let routes: BTreeMap<_, _> = crons
                .iter()
                .map(|value| {
                    let cron = value.as_str().unwrap();
                    (cron, scheduled_rpc(cron).unwrap())
                })
                .collect();
            assert_eq!(
                routes,
                BTreeMap::from([
                    ("* * * * *", "evaluation_app_ids"),
                    ("15 0 * * *", "cleanup_daily")
                ])
            );
        }
        assert_eq!(scheduled_rpc("0 * * * *"), None);
    }
}
