//! Multi-device live scouting: shared sessions (QR + 6-digit code), device tokens, idempotent op
//! ingestion with acknowledgements, and realtime fan-out over WebSocket. Same protocol as apps/api.
use super::{
    auth::{sign_device, verify_device, DeviceClaims},
    body, created,
    dashboard::{OP_COLS, OP_SPEC},
    error::{ApiError, ApiResult},
    matches::{MATCH_COLS, MATCH_FROM, MATCH_SPEC},
    session_user,
    validate::{is_uuid, parse_datetime, V},
    St, User,
};
use crate::db::{self, now, B, I, S};
use axum::{
    body::Bytes,
    extract::{ws::{Message, WebSocket, WebSocketUpgrade}, ConnectInfo, Path, Query, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use rusqlite::OptionalExtension;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{atomic::{AtomicU64, Ordering}, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

const SESSION_HOURS: i64 = 24;

// ───────────── Realtime hub ─────────────
struct Conn { id: u64, device_id: String, label: String, kind: String, role: String, connected_at: String, tx: mpsc::UnboundedSender<Message> }

#[derive(Default)]
pub struct Hub { conns: Mutex<HashMap<String, Vec<Conn>>>, next: AtomicU64 }

impl Hub {
    fn add(&self, match_id: &str, device_id: &str, label: &str, kind: &str, role: &str, tx: mpsc::UnboundedSender<Message>) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.conns.lock().unwrap_or_else(|e| e.into_inner()).entry(match_id.into()).or_default().push(Conn {
            id, device_id: device_id.into(), label: label.into(), kind: kind.into(), role: role.into(), connected_at: now(), tx,
        });
        self.broadcast_presence(match_id);
        id
    }
    fn remove(&self, match_id: &str, id: u64) {
        {
            let mut m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(v) = m.get_mut(match_id) { v.retain(|c| c.id != id); if v.is_empty() { m.remove(match_id); } }
        }
        self.broadcast_presence(match_id);
    }
    pub fn connected(&self, match_id: &str) -> Vec<Value> {
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        let mut seen: Vec<Value> = vec![];
        for c in m.get(match_id).map(|v| v.as_slice()).unwrap_or(&[]) {
            if !seen.iter().any(|d| d["deviceId"] == c.device_id) {
                seen.push(json!({ "deviceId": c.device_id, "label": c.label, "kind": c.kind, "role": c.role, "connectedAt": c.connected_at }));
            }
        }
        seen
    }
    /// Every open connection, for the System Control Center.
    pub fn all(&self) -> Vec<(String, Value)> {
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        m.iter().flat_map(|(mid, v)| v.iter().map(move |c| (mid.clone(), json!({ "deviceId": c.device_id, "label": c.label, "kind": c.kind, "connectedAt": c.connected_at })))).collect()
    }
    pub fn connection_count(&self) -> usize { self.conns.lock().unwrap_or_else(|e| e.into_inner()).values().map(|v| v.len()).sum() }
    fn send(&self, match_id: &str, msg: &Value) {
        let text = msg.to_string();
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for c in m.get(match_id).map(|v| v.as_slice()).unwrap_or(&[]) { let _ = c.tx.send(Message::Text(text.clone().into())); }
    }
    /// Broadcast to every device of a match (used by the stream manager).
    pub fn send_public(&self, match_id: &str, msg: &Value) { self.send(match_id, msg); }
    /// Message for one device of the match (all its connections), e.g. WebRTC signalling.
    fn send_to(&self, match_id: &str, device_id: &str, msg: &Value) {
        let text = msg.to_string();
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for c in m.get(match_id).map(|v| v.as_slice()).unwrap_or(&[]) { if c.device_id == device_id { let _ = c.tx.send(Message::Text(text.clone().into())); } }
    }
    fn broadcast_presence(&self, match_id: &str) { self.send(match_id, &json!({ "type": "presence", "devices": self.connected(match_id) })); }
    /// Disconnect devices after their access was revoked (organiser screens stay unless targeted).
    fn kick(&self, match_id: &str, device: Option<&str>) {
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for c in m.get(match_id).map(|v| v.as_slice()).unwrap_or(&[]) {
            let target = match device { Some(d) => c.device_id == d, None => c.kind != "desktop" };
            if target {
                let _ = c.tx.send(Message::Text(json!({ "type": "revoked" }).to_string().into()));
                let _ = c.tx.send(Message::Close(None));
            }
        }
    }
    pub fn close_all(&self) {
        let m = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for c in m.values().flatten() { let _ = c.tx.send(Message::Close(None)); }
    }
}

// ───────────── Who is calling ─────────────
struct Principal { org_id: String, user_id: Option<String>, device_id: Option<String>, can_write: bool }

fn principal(s: &St, headers: &HeaderMap, query: &HashMap<String, String>, match_id: &str) -> ApiResult<Principal> {
    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).map(str::to_string);
    if let Some(token) = bearer.or_else(|| query.get("token").cloned()) {
        let p = verify_device(&s.jwt_secret, &token).ok_or_else(|| ApiError::new(401, "La sesión del dispositivo caducó. Únete de nuevo."))?;
        if p.typ != "device" || p.mid != match_id { return Err(ApiError::new(403, "Este dispositivo está unido a otro partido")); }
        let c = db::lock(&s.db);
        let ok: Option<(Option<String>, Option<String>, String)> = c.query_row(
            "SELECT d.revoked_at, s.revoked_at, s.expires_at FROM match_devices d JOIN live_sessions s ON s.match_id = d.match_id WHERE d.match_id = ?1 AND d.device_id = ?2",
            (match_id, &p.did), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
        match ok {
            Some((None, None, exp)) if exp > now() => return Ok(Principal { org_id: p.org, user_id: None, device_id: Some(p.did), can_write: true }),
            _ => return Err(ApiError::new(401, "El organizador cerró el acceso a este partido. Únete de nuevo.")),
        }
    }
    let u: User = session_user(s, headers)?;
    let c = db::lock(&s.db);
    if !db::exists(&c, "SELECT 1 FROM matches WHERE id = ?1 AND org_id = ?2", (match_id, &u.org_id))? { return Err(ApiError::not_found("Partido")); }
    Ok(Principal { org_id: u.org_id.clone(), user_id: Some(u.id.clone()), device_id: None, can_write: u.can_edit() })
}

fn organiser(s: &St, headers: &HeaderMap, match_id: &str) -> ApiResult<Principal> {
    let p = principal(s, headers, &HashMap::new(), match_id)?;
    if p.user_id.is_none() || !p.can_write { return Err(ApiError::forbidden("Solo los analistas con sesión iniciada pueden gestionar la sesión en vivo")); }
    Ok(p)
}

pub fn routes() -> Router<St> {
    Router::new()
        .route("/network", get(network))
        .route("/join", post(join))
        .route("/{mid}/session", get(get_session).post(open_session).delete(close_session))
        .route("/{mid}/devices/{did}", delete(revoke_device))
        .route("/{mid}/bootstrap", get(bootstrap))
        .route("/{mid}/ops", get(get_ops).post(post_ops))
        .route("/{mid}/status", post(set_status))
        .route("/{mid}/ws", get(ws))
        .route("/{mid}/vision", get(get_vision).put(put_vision))
        .route("/{mid}/stream", get(get_stream))
        .route("/{mid}/stream/start", post(start_stream))
        .route("/{mid}/stream/stop", post(stop_stream))
        .route("/{mid}/stream/overlay-settings", axum::routing::put(stream_overlay_settings))
        .route("/{mid}/stream/overlay", axum::routing::put(stream_overlay).layer(axum::extract::DefaultBodyLimit::max(4_000_000)))
}

// ───────────── Live streaming (validation mirrors the zod schema in apps/api/src/routes/live.ts) ─────────────
fn bad(path: &str, msg: &str) -> ApiError { ApiError::new(400, "Datos no válidos").with_details(json!([{ "path": path, "message": msg }])) }

fn overlay_prefs(v: &Value) -> ApiResult<Value> {
    let o = v.as_object().ok_or_else(|| bad("overlay", "Tipo de dato no válido"))?;
    if o.keys().any(|k| !["show", "position", "sets", "serve", "title"].contains(&k.as_str())) { return Err(bad("overlay", "Campo no permitido")); }
    let b = |k: &str| o.get(k).and_then(|x| x.as_bool()).ok_or_else(|| bad(k, "Debe ser verdadero o falso"));
    let position = o.get("position").and_then(|x| x.as_str()).filter(|p| ["tl", "tr", "bl", "br"].contains(p)).ok_or_else(|| bad("position", "Opción no válida"))?;
    let title = o.get("title").and_then(|x| x.as_str()).map(|t| t.trim().to_string()).ok_or_else(|| bad("title", "Campo obligatorio"))?;
    if title.chars().count() > 60 { return Err(bad("title", "Máximo 60 caracteres")); }
    Ok(json!({ "show": b("show")?, "position": position, "sets": b("sets")?, "serve": b("serve")?, "title": title }))
}

/// «Visión en vivo»: state and the chain so far (any device of the match).
async fn get_vision(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    principal(&s, &headers, &q, &mid)?;
    Ok(Json(super::livevision::LiveVision::snapshot(&s, &mid).await))
}

/// «Visión en vivo» on / off for the match, with the saved camera to use (organiser).
async fn put_vision(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, b: axum::body::Bytes) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    let b = super::body(&b)?;
    let o = b.as_object().ok_or_else(|| bad("", "Tipo de dato no válido"))?;
    if o.keys().any(|k| !["on", "cameraProfileId"].contains(&k.as_str())) { return Err(bad("", "Campo no permitido")); }
    let on = o.get("on").and_then(|x| x.as_bool()).ok_or_else(|| bad("on", "Campo obligatorio"))?;
    let camera = match o.get("cameraProfileId") {
        None | Some(Value::Null) => None,
        Some(x) => Some(x.as_str().filter(|c| !c.is_empty() && c.len() <= 64 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'))
            .map(String::from).ok_or_else(|| bad("cameraProfileId", "Identificador no válido"))?),
    };
    Ok(Json(json!({ "state": super::livevision::LiveVision::arm(&s, &mid, on, camera).await })))
}

async fn get_stream(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    principal(&s, &headers, &q, &mid)?;
    Ok(Json(json!({ "stream": s.streams.public(&mid) })))
}

async fn start_stream(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, b: axum::body::Bytes) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    let b = super::body(&b)?;
    let o = b.as_object().ok_or_else(|| bad("", "Tipo de dato no válido"))?;
    if o.keys().any(|k| !["destinations", "format", "quality", "overlay", "cameraId"].contains(&k.as_str())) { return Err(bad("", "Campo no permitido")); }
    let camera_id = match o.get("cameraId") {
        None | Some(Value::Null) => None,
        Some(x) => Some(x.as_str().filter(|d| is_uuid(d)).map(String::from).ok_or_else(|| bad("cameraId", "Identificador no válido"))?),
    };
    let arr = o.get("destinations").and_then(|x| x.as_array()).ok_or_else(|| bad("destinations", "Campo obligatorio"))?;
    if arr.is_empty() || arr.len() > 4 { return Err(bad("destinations", "Entre 1 y 4 destinos")); }
    let mut dests = vec![];
    for d in arr {
        let d = d.as_object().ok_or_else(|| bad("destinations", "Tipo de dato no válido"))?;
        if d.keys().any(|k| !["name", "platform", "url"].contains(&k.as_str())) { return Err(bad("destinations", "Campo no permitido")); }
        let name = d.get("name").and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty() && x.chars().count() <= 40).ok_or_else(|| bad("name", "Entre 1 y 40 caracteres"))?;
        let platform = d.get("platform").and_then(|x| x.as_str()).filter(|p| ["youtube", "facebook", "instagram", "tiktok", "twitch", "custom"].contains(p)).ok_or_else(|| bad("platform", "Opción no válida"))?;
        let url = d.get("url").and_then(|x| x.as_str()).map(|x| x.trim().to_string()).unwrap_or_default();
        let ok = (url.starts_with("rtmp://") || url.starts_with("rtmps://")) && url.len() <= 600 && url.len() > 9
            && !url.chars().any(|c| c.is_whitespace() || "|[]'\"".contains(c));
        if !ok { return Err(bad("url", "Debe empezar por rtmp:// o rtmps:// (sin espacios)")); }
        dests.push(super::stream::Dest { name, platform: platform.to_string(), url });
    }
    let pick = |k: &str, opts: &[&str], def: &str| -> ApiResult<String> {
        match o.get(k) { None | Some(Value::Null) => Ok(def.into()), Some(x) => x.as_str().filter(|v| opts.contains(v)).map(String::from).ok_or_else(|| bad(k, "Opción no válida")) }
    };
    let format = pick("format", &["landscape", "portrait"], "landscape")?;
    let quality = pick("quality", &["720p", "1080p"], "720p")?;
    let overlay = match o.get("overlay") { None | Some(Value::Null) => super::stream::default_overlay(), Some(v) => overlay_prefs(v)? };
    if super::media::ffmpeg(&s.data_dir).await.is_none() { return Err(ApiError::new(409, "FFmpeg no está disponible en este equipo: no se puede transmitir")); }
    let st = super::stream::Streams::start(&s, &mid, super::stream::Config { destinations: dests, format, quality, overlay, camera_id });
    Ok(Json(json!({ "stream": st })))
}

async fn stop_stream(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    Ok(Json(json!({ "stream": super::stream::Streams::stop(&s, &mid) })))
}

async fn stream_overlay_settings(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, b: axum::body::Bytes) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    let prefs = overlay_prefs(&super::body(&b)?)?;
    Ok(Json(json!({ "stream": super::stream::Streams::set_overlay_prefs(&s, &mid, prefs) })))
}

/// Scoreboard overlay image (transparent PNG drawn by the browser), sent by the camera or the studio screen.
async fn stream_overlay(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>, b: axum::body::Bytes) -> ApiResult<Json<Value>> {
    use base64::Engine;
    check_mid(&mid)?;
    principal(&s, &headers, &q, &mid)?;
    let b = super::body(&b)?;
    let png = b.get("png").and_then(|x| x.as_str()).filter(|x| x.len() <= 3_900_000).ok_or_else(|| bad("png", "Campo obligatorio"))?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(png).map_err(|_| bad("png", "Imagen no válida"))?;
    if bytes.len() < 8 || bytes[..4] != [0x89, 0x50, 0x4E, 0x47] { return Err(ApiError::new(400, "La imagen del marcador no es un PNG")); }
    s.streams.set_overlay_image(&mid, bytes);
    Ok(Json(json!({ "ok": true })))
}

fn check_mid(mid: &str) -> ApiResult<()> {
    if is_uuid(mid) { Ok(()) } else { Err(ApiError::new(400, "Datos no válidos").with_details(json!([{ "path": "matchId", "message": "Identificador no válido" }]))) }
}

fn active_session(c: &rusqlite::Connection, mid: &str) -> ApiResult<Option<Value>> {
    Ok(db::one(c, "SELECT join_code, join_secret, expires_at FROM live_sessions WHERE match_id = ?1 AND revoked_at IS NULL AND expires_at > ?2",
        (mid, now()), &[("code", S), ("secret", S), ("expiresAt", S)])?)
}

// ───────────── Session management (organiser, desktop) ─────────────
async fn get_session(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    let c = db::lock(&s.db);
    let online: Vec<String> = s.hub.connected(&mid).iter().filter_map(|d| d["deviceId"].as_str().map(str::to_string)).collect();
    let mut devices = db::all(&c, "SELECT device_id, label, kind, joined_at, last_seen_at FROM match_devices WHERE match_id = ?1 AND revoked_at IS NULL ORDER BY joined_at",
        [&mid], &[("deviceId", S), ("label", S), ("kind", S), ("joinedAt", S), ("lastSeenAt", S)])?;
    for d in devices.iter_mut() { d["online"] = json!(online.iter().any(|o| d["deviceId"] == o.as_str())); }
    Ok(Json(json!({ "session": active_session(&c, &mid)?, "devices": devices })))
}

async fn open_session(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>) -> ApiResult<Response> {
    check_mid(&mid)?;
    let p = organiser(&s, &headers, &mid)?;
    let mut c = db::lock(&s.db);
    if let Some(sess) = active_session(&c, &mid)? { return Ok(Json(json!({ "session": sess })).into_response()); }
    let tx = c.transaction()?;
    tx.execute("DELETE FROM live_sessions WHERE match_id = ?1", [&mid])?;
    let expires = (chrono::Utc::now() + chrono::Duration::hours(SESSION_HOURS)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let mut rng = rand::rng();
    for _ in 0..20 {
        let code = format!("{:06}", rng.random_range(0..1_000_000u32));
        let secret: String = (0..24).map(|_| format!("{:02x}", rng.random::<u8>())).collect();
        let n = tx.execute("INSERT INTO live_sessions(match_id, join_code, join_secret, created_by, created_at, expires_at) VALUES (?1,?2,?3,?4,?5,?6)
            ON CONFLICT DO NOTHING", (&mid, &code, &secret, &p.user_id, now(), &expires))?;
        if n == 1 {
            tx.commit()?;
            crate::monitor::global().info("live", &format!("Sesión compartida abierta (código {code})"));
            return Ok(created(json!({ "session": { "code": code, "secret": secret, "expiresAt": expires } })));
        }
    }
    Err(ApiError::new(503, "No se pudo generar un código, inténtalo de nuevo"))
}

async fn close_session(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    {
        let c = db::lock(&s.db);
        let t = now();
        c.execute("UPDATE live_sessions SET revoked_at = ?2 WHERE match_id = ?1 AND revoked_at IS NULL", (&mid, &t))?;
        c.execute("UPDATE match_devices SET revoked_at = ?2 WHERE match_id = ?1 AND revoked_at IS NULL AND kind <> 'desktop'", (&mid, &t))?;
    }
    s.hub.kick(&mid, None);
    crate::monitor::global().info("live", "Sesión compartida cerrada: dispositivos desconectados");
    Ok(Json(json!({ "ok": true })))
}

async fn revoke_device(State(s): State<St>, headers: HeaderMap, Path((mid, did)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    db::lock(&s.db).execute("UPDATE match_devices SET revoked_at = ?3 WHERE match_id = ?1 AND device_id = ?2", (&mid, &did, now()))?;
    s.hub.kick(&mid, Some(&did));
    crate::monitor::global().info("live", &format!("Dispositivo quitado ({did})"));
    Ok(Json(json!({ "ok": true })))
}

/// LAN addresses so the desktop can build a QR a phone on the same Wi-Fi can open.
pub fn lan_addresses() -> Vec<String> {
    if_addrs::get_if_addrs().unwrap_or_default().into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.ip() { std::net::IpAddr::V4(v4) if !v4.is_link_local() => Some(v4.to_string()), _ => None })
        .collect()
}

async fn network(State(s): State<St>) -> Json<Value> {
    let hp = s.https_port.load(Ordering::Relaxed);
    Json(json!({ "addresses": lan_addresses(), "publicUrl": std::env::var("PUBLIC_URL").ok(), "httpsPort": if hp == 0 { Value::Null } else { json!(hp) } }))
}

// ───────────── Joining (no account: the code / QR is the credential) ─────────────
static ATTEMPTS: Mutex<Option<HashMap<String, (u32, Instant)>>> = Mutex::new(None);
fn rate_limit(key: &str) -> ApiResult<()> {
    let mut g = ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    let now_i = Instant::now();
    let e = m.entry(key.into()).or_insert((0, now_i + Duration::from_secs(600)));
    if e.1 < now_i { *e = (0, now_i + Duration::from_secs(600)); }
    e.0 += 1;
    if e.0 > 10 { return Err(ApiError::new(429, "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.")); }
    Ok(())
}

async fn join(State(s): State<St>, ConnectInfo(addr): ConnectInfo<SocketAddr>, b: Bytes) -> ApiResult<Json<Value>> {
    let b = body(&b)?;
    let mut v = V::new(&b);
    let code = v.raw_s("code", 6);
    if code.len() != 6 || !code.chars().all(|ch| ch.is_ascii_digit()) { v.custom("code", "El código tiene 6 dígitos") }
    let secret = if v.has("secret") { Some(v.raw_s("secret", 100)) } else { None };
    let device_id = v.uuid("deviceId");
    let label = v.s("label", 1, 40);
    let kind = v.one_of("kind", &["desktop", "phone", "tablet"]);
    v.finish()?;
    if secret.is_none() { rate_limit(&format!("join:{}", addr.ip()))?; }
    let c = db::lock(&s.db);
    let row: Option<(String, String, String, String)> = c.query_row(
        "SELECT s.match_id, s.join_secret, s.expires_at, m.org_id FROM live_sessions s JOIN matches m ON m.id = s.match_id
         WHERE s.join_code = ?1 AND s.revoked_at IS NULL AND s.expires_at > ?2", (&code, now()),
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?;
    let Some((mid, real_secret, expires, org)) = row else { return Err(ApiError::new(404, "Código no válido o caducado")); };
    if let Some(sec) = &secret {
        use subtle::ConstantTimeEq;
        if sec.len() != real_secret.len() || !bool::from(sec.as_bytes().ct_eq(real_secret.as_bytes())) {
            return Err(ApiError::new(404, "Código no válido o caducado"));
        }
    }
    let t = now();
    c.execute("INSERT INTO match_devices(match_id, device_id, label, kind, joined_at, last_seen_at) VALUES (?1,?2,?3,?4,?5,?5)
        ON CONFLICT (match_id, device_id) DO UPDATE SET label = excluded.label, kind = excluded.kind, last_seen_at = excluded.last_seen_at",
        (&mid, &device_id, &label, &kind, &t))?;
    let revoked: Option<String> = c.query_row("SELECT revoked_at FROM match_devices WHERE match_id = ?1 AND device_id = ?2", (&mid, &device_id), |r| r.get(0))?;
    if revoked.is_some() { return Err(ApiError::forbidden("El organizador quitó este dispositivo del partido")); }
    let exp = chrono::DateTime::parse_from_rfc3339(&expires).map(|d| d.timestamp()).unwrap_or(0).max(chrono::Utc::now().timestamp() + 60);
    let token = sign_device(&s.jwt_secret, &DeviceClaims { typ: "device".into(), mid: mid.clone(), did: device_id, org, exp });
    crate::monitor::global().info("live", &format!("Dispositivo unido: «{label}» ({kind}) desde {}", addr.ip()));
    Ok(Json(json!({ "token": token, "matchId": mid, "expiresAt": expires })))
}

// ───────────── Match data for any participant ─────────────
async fn bootstrap(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    let p = principal(&s, &headers, &q, &mid)?;
    let c = db::lock(&s.db);
    let m = db::one(&c, &format!("SELECT {MATCH_COLS} FROM {MATCH_FROM} WHERE m.id = ?1 AND m.org_id = ?2"), (&mid, &p.org_id), MATCH_SPEC)?
        .ok_or_else(|| ApiError::not_found("Partido"))?;
    let dict: Option<String> = c.query_row("SELECT definition FROM coding_dictionaries WHERE id = ?1", [m["dictionaryId"].as_str().unwrap_or("")], |r| r.get(0)).optional()?;
    let team_data = |team: &str| -> ApiResult<Value> {
        // Roster of the match season; without a season, the team's most recent season with a roster.
        let season: Option<String> = match m["seasonId"].as_str() {
            Some(sid) => Some(sid.to_string()),
            None => c.query_row("SELECT r.season_id FROM team_roster r JOIN seasons s ON s.id = r.season_id WHERE r.team_id = ?1 ORDER BY s.starts_on DESC LIMIT 1", [team], |r| r.get(0)).optional()?,
        };
        let Some(season) = season else { return Ok(json!({ "roster": [], "defaultLineup": null })) };
        let roster = db::all(&c, "SELECT r.player_id, r.jersey_number, r.position, p.first_name, p.last_name, r.is_captain FROM team_roster r JOIN players p ON p.id = r.player_id
            WHERE r.team_id = ?1 AND r.season_id = ?2 AND r.is_active = 1 ORDER BY r.jersey_number", (team, &season),
            &[("playerId", S), ("jerseyNumber", I), ("position", S), ("firstName", S), ("lastName", S), ("isCaptain", B)])?;
        let mut st = c.prepare_cached("SELECT slot, player_id, role, system FROM team_default_lineups WHERE team_id = ?1 AND season_id = ?2")?;
        let rows: Vec<(i64, String, Option<String>, Option<String>)> = st.query_map((team, &season), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<_, _>>()?;
        let roles: Map<String, Value> = rows.iter().filter_map(|(_, p, r, _)| r.as_ref().map(|r| (p.clone(), json!(r)))).collect();
        let system = rows.iter().find_map(|(_, _, _, s)| s.clone());
        let slots: Vec<(i64, String)> = rows.into_iter().map(|(s, p, _, _)| (s, p)).collect();
        let mut st = c.prepare_cached("SELECT player_id FROM team_default_liberos WHERE team_id = ?1 AND season_id = ?2")?;
        let libs: Vec<String> = st.query_map((team, &season), |r| r.get(0))?.collect::<Result<_, _>>()?;
        let default_lineup = if slots.len() == 6 {
            let map: Map<String, Value> = slots.into_iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
            json!({ "slots": map, "liberos": libs, "roles": if roles.is_empty() { Value::Null } else { Value::Object(roles) }, "system": system })
        } else { Value::Null };
        Ok(json!({ "roster": roster, "defaultLineup": default_lineup }))
    };
    let home = team_data(m["homeTeamId"].as_str().unwrap())?;
    let away = team_data(m["awayTeamId"].as_str().unwrap())?;
    let dictionary: Value = dict.and_then(|d| serde_json::from_str(&d).ok()).unwrap_or(Value::Null);
    Ok(Json(json!({ "match": m, "dictionary": dictionary, "home": home, "away": away, "you": { "canWrite": p.can_write, "deviceId": p.device_id } })))
}

fn ops_since(c: &rusqlite::Connection, mid: &str, after: i64) -> ApiResult<Vec<Value>> {
    // Includes very recent rows too, so a reconnecting device never misses an op.
    let recent = (chrono::Utc::now() - chrono::Duration::seconds(30)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    Ok(db::all(c, &format!("SELECT {OP_COLS} FROM match_ops WHERE match_id = ?1 AND (server_seq > ?2 OR received_at > ?3) ORDER BY server_seq"),
        (mid, after, &recent), OP_SPEC)?)
}

async fn get_ops(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    let after: i64 = q.get("after").and_then(|a| a.parse().ok()).filter(|a: &i64| *a >= 0).unwrap_or(0);
    principal(&s, &headers, &q, &mid)?;
    let c = db::lock(&s.db);
    Ok(Json(json!({ "ops": ops_since(&c, &mid, after)? })))
}

// ───────────── Op validation (mirrors the zod schema; unknown keys are dropped) ─────────────
fn side(v: &Value) -> Option<Value> { v.as_str().filter(|s| *s == "H" || *s == "A").map(|s| json!(s)) }
fn pid(v: &Value) -> Option<String> { v.as_str().filter(|s| !s.is_empty() && s.len() <= 64).map(str::to_string) }
fn short(v: &Value, max: usize) -> Option<String> { v.as_str().filter(|s| s.chars().count() <= max).map(str::to_string) }

fn extras(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let allowed = ["startZone", "endZone", "type", "blockers", "note", "serve", "attack", "auto"];
    if o.keys().any(|k| !allowed.contains(&k.as_str())) { return None; } // strict
    let mut out = Map::new();
    for (k, val) in o {
        let ok = match (k.as_str(), val) {
            (_, Value::Null) => true,
            ("startZone" | "endZone", x) => x.as_i64().map_or(false, |n| (1..=9).contains(&n)) && x.is_i64(),
            ("blockers", x) => x.as_i64().map_or(false, |n| (0..=3).contains(&n)) && x.is_i64(),
            ("type", x) => short(x, 32).is_some(),
            ("note", x) => short(x, 200).is_some(),
            ("serve" | "attack", x) => serve_path(x).is_some(),
            ("auto", x) => auto_source(x).is_some(),
            _ => false,
        };
        if !ok { return None; }
        out.insert(k.clone(), val.clone());
    }
    Some(Value::Object(out))
}

/** An action accepted from the video detection: exactly these keys (mirrors the zod `autoSource`). */
fn auto_source(v: &Value) -> Option<()> {
    let o = v.as_object()?;
    let keys = ["source", "engine", "confidence", "videoId", "ms", "review", "batchId"];
    if o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())) { return None; }
    if o.get("source")?.as_str()? != "vision" { return None; }
    let nonempty = |k: &str, max: usize| o.get(k).and_then(|x| x.as_str()).filter(|s| !s.is_empty() && s.chars().count() <= max).map(|_| ());
    nonempty("engine", 40)?; nonempty("videoId", 64)?; nonempty("batchId", 64)?;
    let c = o.get("confidence")?.as_f64()?;
    if !(0.0..=1.0).contains(&c) { return None; }
    let ms = o.get("ms")?;
    if !ms.is_i64() && !ms.is_u64() { return None; }
    if !(0..=86_400_000).contains(&ms.as_i64()?) { return None; }
    if !["auto", "confirmada", "corregida"].contains(&o.get("review")?.as_str()?) { return None; }
    Some(())
}

/** Serve arrow, normalized to the full court: exactly x1,y1,x2,y2 in [0,1]. */
fn serve_path(v: &Value) -> Option<()> {
    let o = v.as_object()?;
    if o.len() != 4 { return None; }
    for k in ["x1", "y1", "x2", "y2"] { let n = o.get(k)?.as_f64()?; if !(0.0..=1.0).contains(&n) { return None; } }
    Some(())
}

const ROLES: [&str; 6] = ["S", "OPP", "OH1", "OH2", "MB1", "MB2"];

fn lineup(v: &Value) -> Option<Value> {
    if v.is_null() { return Some(Value::Null); }
    let o = v.as_object()?;
    let slots_in = o.get("slots")?.as_object()?;
    let mut slots = Map::new();
    for s in 1..=6 {
        match slots_in.get(&s.to_string()) {
            None | Some(Value::Null) => {}
            Some(x) => { slots.insert(s.to_string(), json!(pid(x)?)); }
        }
    }
    let liberos: Vec<Value> = match o.get("liberos") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(a)) if a.len() <= 2 => a.iter().map(|x| pid(x).map(Value::from)).collect::<Option<_>>()?,
        _ => return None,
    };
    let mut out = json!({ "slots": slots, "liberos": liberos });
    match o.get("setterId") { None => {}, Some(Value::Null) => out["setterId"] = Value::Null, Some(x) => out["setterId"] = json!(pid(x)?) }
    match o.get("roles") {
        None => {}, Some(Value::Null) => out["roles"] = Value::Null,
        Some(Value::Object(r)) if r.len() <= 6 => {
            let mut m = Map::new();
            for (k, x) in r { pid(&json!(k))?; let role = x.as_str().filter(|x| ROLES.contains(x))?; m.insert(k.clone(), json!(role)); }
            out["roles"] = Value::Object(m);
        }
        _ => return None,
    }
    match o.get("system") {
        None => {}, Some(Value::Null) => out["system"] = Value::Null,
        Some(x) => out["system"] = json!(x.as_str().filter(|x| *x == "5-1" || *x == "custom")?),
    }
    Some(out)
}

fn payload(p: &Value) -> Option<Value> {
    let t = p.get("type")?.as_str()?;
    Some(match t {
        "set.start" => {
            let l = p.get("lineups")?;
            let mut o = json!({ "type": t, "firstServe": side(p.get("firstServe")?)?, "lineups": { "H": lineup(l.get("H")?)?, "A": lineup(l.get("A")?)? } });
            match p.get("track") {
                None | Some(Value::Null) => {}
                Some(Value::Object(tr)) if tr.len() == 2 => {
                    o["track"] = json!({ "serve": tr.get("serve")?.as_bool()?, "attack": tr.get("attack")?.as_bool()? });
                }
                _ => return None,
            }
            match p.get("media") {
                None | Some(Value::Null) => {}
                Some(Value::Object(m)) if m.len() == 2 => {
                    let source = m.get("source")?.as_str().filter(|s| ["none", "phone", "computer"].contains(s))?;
                    o["media"] = json!({ "source": source, "stream": m.get("stream")?.as_bool()? });
                }
                _ => return None,
            }
            o
        }
        "action" => {
            let player = match p.get("playerId")? { Value::Null => Value::Null, x => json!(pid(x)?) };
            let mut o = json!({ "type": t, "side": side(p.get("side")?)?, "playerId": player, "skill": short(p.get("skill")?, 32)?, "evaluation": short(p.get("evaluation")?, 32)? });
            if let Some(x) = p.get("extras") { o["extras"] = extras(x)?; }
            o
        }
        "point" => {
            let mut o = json!({ "type": t, "side": side(p.get("side")?)? });
            if let Some(r) = p.get("reason") { o["reason"] = json!(short(r, 60)?); }
            o
        }
        "substitution" => json!({ "type": t, "side": side(p.get("side")?)?, "outId": pid(p.get("outId")?)?, "inId": pid(p.get("inId")?)? }),
        "libero" => json!({ "type": t, "side": side(p.get("side")?)?, "direction": p.get("direction")?.as_str().filter(|d| *d == "in" || *d == "out")?,
            "liberoId": pid(p.get("liberoId")?)?, "playerId": pid(p.get("playerId")?)? }),
        "void" => json!({ "type": t, "targetId": p.get("targetId")?.as_str().filter(|x| is_uuid(x))? }),
        "amend" => {
            let ch = p.get("changes")?.as_object()?;
            let mut out = Map::new();
            if let Some(x) = ch.get("playerId") { out.insert("playerId".into(), if x.is_null() { Value::Null } else { json!(pid(x)?) }); }
            if let Some(x) = ch.get("evaluation") { out.insert("evaluation".into(), json!(short(x, 32)?)); }
            if let Some(x) = ch.get("extras") { out.insert("extras".into(), extras(x)?); }
            json!({ "type": t, "targetId": p.get("targetId")?.as_str().filter(|x| is_uuid(x))?, "changes": out })
        }
        _ => return None,
    })
}

struct OpIn { id: String, device_id: String, device_seq: i64, created_at: String, payload: Value }

fn parse_ops(b: &Value) -> ApiResult<Vec<OpIn>> {
    let bad = |m: &str| ApiError::new(400, "Datos no válidos").with_details(json!([{ "path": "ops", "message": m }]));
    let arr = b.get("ops").and_then(|x| x.as_array()).ok_or_else(|| bad("Campo obligatorio"))?;
    if arr.is_empty() || arr.len() > 500 { return Err(bad("Entre 1 y 500 eventos")); }
    arr.iter().map(|o| {
        let id = o.get("id").and_then(|x| x.as_str()).filter(|x| is_uuid(x)).ok_or_else(|| bad("Identificador no válido"))?;
        let did = o.get("deviceId").and_then(|x| x.as_str()).filter(|x| is_uuid(x)).ok_or_else(|| bad("Identificador no válido"))?;
        let seq = o.get("deviceSeq").and_then(|x| x.as_i64()).filter(|n| *n >= 0).ok_or_else(|| bad("Secuencia no válida"))?;
        let at = o.get("createdAt").and_then(|x| x.as_str()).and_then(parse_datetime).ok_or_else(|| bad("Fecha y hora no válidas"))?;
        let p = o.get("payload").and_then(payload).ok_or_else(|| bad("Evento no válido"))?;
        Ok(OpIn { id: id.into(), device_id: did.into(), device_seq: seq, created_at: at, payload: p })
    }).collect()
}

/// Idempotent ingestion with acknowledgements: re-sending an op returns its original server sequence.
async fn post_ops(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    let p = principal(&s, &headers, &HashMap::new(), &mid)?;
    if !p.can_write { return Err(ApiError::forbidden("Tu rol no permite registrar acciones")); }
    let ops = parse_ops(&body(&b)?)?;
    if let Some(d) = &p.device_id {
        if ops.iter().any(|o| &o.device_id != d) { return Err(ApiError::forbidden("Los eventos deben llevar el identificador de este dispositivo")); }
    }
    let (mut acks, mut rejected, mut fresh) = (vec![], vec![], vec![]);
    {
        let mut c = db::lock(&s.db);
        let tx = c.transaction()?;
        let received = now();
        for o in &ops {
            let ins: Option<i64> = tx.query_row(
                "INSERT INTO match_ops(id, match_id, device_id, device_seq, op_type, payload, author_id, client_created_at, received_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT DO NOTHING RETURNING server_seq",
                rusqlite::params![&o.id, &mid, &o.device_id, o.device_seq, o.payload["type"].as_str(), o.payload.to_string(), &p.user_id, &o.created_at, &received],
                |r| r.get(0)).optional()?;
            if let Some(seq) = ins { acks.push(json!({ "id": o.id, "serverSeq": seq })); fresh.push(seq); continue; }
            // Already stored: acknowledge if it is the same op, otherwise report the clash.
            let same: Option<i64> = tx.query_row("SELECT server_seq FROM match_ops WHERE id = ?1 AND match_id = ?2", (&o.id, &mid), |r| r.get(0)).optional()?;
            match same {
                Some(seq) => acks.push(json!({ "id": o.id, "serverSeq": seq })),
                None => rejected.push(json!({ "id": o.id, "reason": "Identificador de evento en conflicto" })),
            }
        }
        tx.execute("UPDATE matches SET status = 'live' WHERE id = ?1 AND status = 'scheduled'", [&mid])?;
        if let Some(d) = &p.device_id { tx.execute("UPDATE match_devices SET last_seen_at = ?3 WHERE match_id = ?1 AND device_id = ?2", (&mid, d, now()))?; }
        tx.commit()?;
        if !fresh.is_empty() {
            let placeholders = fresh.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let rows = db::all(&c, &format!("SELECT {OP_COLS} FROM match_ops WHERE server_seq IN ({placeholders}) ORDER BY server_seq"),
                rusqlite::params_from_iter(fresh.iter()), OP_SPEC)?;
            drop(c);
            s.hub.send(&mid, &json!({ "type": "ops", "ops": rows }));
        }
    }
    Ok(Json(json!({ "acks": acks, "rejected": rejected })))
}

async fn set_status(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    check_mid(&mid)?;
    organiser(&s, &headers, &mid)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let status = v.one_of("status", &["live", "finished"]);
    v.finish()?;
    db::lock(&s.db).execute("UPDATE matches SET status = ?2 WHERE id = ?1", (&mid, &status))?;
    crate::monitor::global().info("matches", &format!("Partido {mid} marcado como {status}"));
    Ok(Json(json!({ "ok": true })))
}

// ───────────── Realtime channel ─────────────
async fn ws(State(s): State<St>, headers: HeaderMap, Path(mid): Path<String>, Query(q): Query<HashMap<String, String>>, up: WebSocketUpgrade) -> Response {
    // Authenticate before upgrading; failures are reported in-band like the Node server.
    let role = q.get("role").cloned().filter(|r| ["scout", "camera", "overlay", "studio"].contains(&r.as_str())).unwrap_or_else(|| "scout".into());
    let auth = (|| -> ApiResult<(Principal, String, String, String)> {
        check_mid(&mid)?;
        let device = q.get("deviceId").filter(|d| is_uuid(d)).cloned().ok_or_else(|| ApiError::new(400, "Solicitud no válida"))?;
        let label = q.get("label").cloned().unwrap_or_else(|| "Device".into()).chars().take(40).collect::<String>();
        let kind = q.get("kind").cloned().filter(|k| ["desktop", "phone", "tablet"].contains(&k.as_str())).unwrap_or_else(|| "desktop".into());
        let p = principal(&s, &headers, &q, &mid)?;
        Ok((p, device, label, kind))
    })();
    up.on_upgrade(move |socket| async move {
        match auth {
            Ok((p, device, label, kind)) => run_socket(s, socket, mid, p, device, label, kind, role).await,
            Err(e) => {
                let mut socket = socket;
                let _ = socket.send(Message::Text(json!({ "type": "error", "status": e.status.as_u16(), "message": e.message }).to_string().into())).await;
                let _ = socket.send(Message::Close(None)).await;
            }
        }
    })
}

async fn run_socket(s: St, socket: WebSocket, mid: String, p: Principal, device: String, label: String, kind: String, role: String) {
    let device_id = p.device_id.clone().unwrap_or(device);
    if let Some(uid) = &p.user_id {
        let t = now();
        let _ = db::lock(&s.db).execute("INSERT INTO match_devices(match_id, device_id, label, kind, user_id, joined_at, last_seen_at) VALUES (?1,?2,?3,?4,?5,?6,?6)
            ON CONFLICT (match_id, device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, label = excluded.label", (&mid, &device_id, &label, &kind, uid, &t));
    }
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    let conn_id = s.hub.add(&mid, &device_id, &label, &kind, &role, tx.clone());
    crate::monitor::global().info("ws", &format!("Conectado: «{label}» ({kind})"));
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let close = matches!(m, Message::Close(_));
            if sink.send(m).await.is_err() || close { break; }
        }
    });
    // Liveness: ping every 15 s; a peer that stays silent for 45 s is dropped.
    let pinger = {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut t = tokio::time::interval(Duration::from_secs(15));
            loop { t.tick().await; if tx.send(Message::Ping(Vec::new().into())).is_err() { break; } }
        })
    };
    loop {
        let next = tokio::time::timeout(Duration::from_secs(45), stream.next()).await;
        let msg = match next { Ok(Some(Ok(m))) => m, _ => break };
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    // WebRTC signalling (offer/answer/ICE) between two devices of this match; the server only relays.
                    if v["type"] == "signal" {
                        if let Some(to) = v["to"].as_str().filter(|d| is_uuid(d)) {
                            if t.len() <= 65536 { s.hub.send_to(&mid, to, &json!({ "type": "signal", "from": device_id, "data": v["data"] })); }
                        }
                        continue;
                    }
                    if v["type"] == "hello" {
                        let since = v["since"].as_i64().unwrap_or(0);
                        let ops = { let c = db::lock(&s.db); ops_since(&c, &mid, since) };
                        if let Ok(ops) = ops {
                            let _ = tx.send(Message::Text(json!({ "type": "ops", "ops": ops, "initial": true }).to_string().into()));
                        }
                        let _ = tx.send(Message::Text(json!({ "type": "presence", "devices": s.hub.connected(&mid) }).to_string().into()));
                        let _ = tx.send(Message::Text(json!({ "type": "stream", "stream": s.streams.public(&mid) }).to_string().into()));
                        let _ = tx.send(Message::Text(json!({ "type": "vision", "state": s.live_vision.state(&mid) }).to_string().into()));
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    pinger.abort();
    s.hub.remove(&mid, conn_id);
    let _ = tx.send(Message::Close(None));
    drop(tx);
    let _ = writer.await;
    crate::monitor::global().info("ws", &format!("Desconectado: «{label}»"));
}
