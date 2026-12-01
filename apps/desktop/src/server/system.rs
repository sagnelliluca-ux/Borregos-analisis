//! System Control Center data: resource usage, database health, services, network, devices,
//! errors and activity. Everything is sampled on request — nothing runs in the background.
use super::{error::ApiResult, live::lan_addresses, St, User};
use crate::db;
use axum::{extract::{Query, State}, routing::get, Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;

pub fn routes() -> Router<St> { Router::new().route("/", get(overview)) }

fn file_size(p: &std::path::Path) -> u64 { std::fs::metadata(p).map(|m| m.len()).unwrap_or(0) }

async fn overview(State(s): State<St>, _u: User, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let mon = crate::monitor::global();
    let resources = mon.sample();
    let port = s.port.load(std::sync::atomic::Ordering::Relaxed);

    let (db_ok, journal, integrity, counts, last_op) = {
        let c = db::lock(&s.db);
        let journal: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap_or_default();
        // Full check only on explicit request: it reads the whole file.
        let integrity: Option<String> = if q.get("check").map_or(false, |v| v == "1") {
            c.query_row("PRAGMA quick_check", [], |r| r.get(0)).ok()
        } else { None };
        let counts = json!({
            "matches": db::count(&c, "SELECT count(*) FROM matches", []).unwrap_or(0),
            "events": db::count(&c, "SELECT count(*) FROM match_ops", []).unwrap_or(0),
            "players": db::count(&c, "SELECT count(*) FROM players", []).unwrap_or(0),
            "teams": db::count(&c, "SELECT count(*) FROM teams", []).unwrap_or(0),
            "users": db::count(&c, "SELECT count(*) FROM users", []).unwrap_or(0),
        });
        let last: Option<String> = c.query_row("SELECT max(received_at) FROM match_ops", [], |r| r.get(0)).unwrap_or(None);
        let ok: bool = c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0)).is_ok();
        (ok, journal, integrity, counts, last)
    };
    let wal = s.db_path.with_extension("db-wal");
    let addresses = lan_addresses();
    let connections = s.hub.connection_count();
    let errors = mon.recent(Some("error"), 50);

    let devices: Vec<Value> = {
        let all = s.hub.all();
        let c = db::lock(&s.db);
        all.into_iter().map(|(mid, mut d)| {
            let name: Option<String> = c.query_row("SELECT h.name || ' – ' || a.name FROM matches m JOIN teams h ON h.id = m.home_team_id JOIN teams a ON a.id = m.away_team_id WHERE m.id = ?1",
                [&mid], |r| r.get(0)).ok();
            d["matchId"] = json!(mid);
            d["matchName"] = json!(name);
            d
        }).collect()
    };

    let services = json!([
        { "name": "Servidor local (HTTP)", "status": "ok", "detail": format!("Escuchando en el puerto {port} · red local: {}", if addresses.is_empty() { "sin red".to_string() } else { addresses.join(", ") }) },
        { "name": "Tiempo real (WebSocket)", "status": "ok", "detail": format!("{connections} conexión(es) activa(s)") },
        { "name": "Base de datos (SQLite)", "status": if db_ok { "ok" } else { "error" }, "detail": format!("Modo {journal}") },
        { "name": "Interfaz de escritorio (WebView2)", "status": if s.gui { "ok" } else { "off" }, "detail": if s.gui { "Ventana nativa activa" } else { "Modo servidor sin ventana" } },
        { "name": "Registro de actividad", "status": "ok", "detail": s.data_dir.join("logs").display().to_string() },
    ]);

    Ok(Json(json!({
        "app": {
            "name": "Borregos Performance", "version": env!("CARGO_PKG_VERSION"), "startedAt": mon.started_at,
            "platform": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH), "dataDir": s.data_dir.display().to_string(),
            "runtime": "desktop",
        },
        "resources": resources,
        "database": {
            "ok": db_ok, "path": s.db_path.display().to_string(), "sizeBytes": file_size(&s.db_path), "walBytes": file_size(&wal),
            "journalMode": journal, "integrity": integrity, "counts": counts, "lastEventAt": last_op,
        },
        "services": services,
        "network": { "port": port, "addresses": addresses, "lanUrls": lan_addresses().iter().map(|a| format!("http://{a}:{port}")).collect::<Vec<_>>() },
        "video": video_status(&s),
        "devices": devices,
        "errors": errors,
        "activity": mon.recent(q.get("level").map(String::as_str).filter(|l| ["info", "warn", "error"].contains(l)), 200),
    })))
}

/// Video library status. Reports FFmpeg without running it (it is resolved on first export/recording).
fn video_status(s: &St) -> Value {
    let (n, bytes) = {
        let c = db::lock(&s.db);
        (db::count(&c, "SELECT count(*) FROM videos", []).unwrap_or(0),
         db::count(&c, "SELECT coalesce(sum(size_bytes),0) FROM videos", []).unwrap_or(0))
    };
    let ff = match super::media::known() {
        Some(Some(v)) => format!("FFmpeg {v} listo para exportar"),
        Some(None) => "FFmpeg no disponible: la exportación a MP4 está desactivada".to_string(),
        None if cfg!(bp_bundled_ffmpeg) => "FFmpeg incluido; se prepara en el primer uso".to_string(),
        None => "FFmpeg se comprobará al exportar".to_string(),
    };
    json!({ "status": if matches!(super::media::known(), Some(None)) { "error" } else { "ok" },
            "message": format!("{n} video(s) · {:.1} GB · {ff}", bytes as f64 / 1e9), "count": n, "bytes": bytes })
}
