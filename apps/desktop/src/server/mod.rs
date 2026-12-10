//! Local HTTP + WebSocket server. Same API contract as apps/api (Node/Fastify), backed by SQLite,
//! serving the embedded web app. It is what the desktop window and the phones/iPads on the LAN talk to.
pub mod error;
pub mod validate;
mod auth;
mod users;
mod seasons;
mod teams;
mod players;
mod dashboard;
mod matches;
pub mod live;
pub mod stream;
mod system;
mod lineup;
mod media;
mod video;
pub mod vision;
pub mod livevision;

use crate::db::{self, Db};
use axum::{
    body::{Body, Bytes},
    extract::{FromRequestParts, Request, State},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use error::{ApiError, ApiResult};
use include_dir::{include_dir, Dir};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

static WEB: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../web/dist");
pub const SESSION_COOKIE: &str = "vs_session";
pub const SESSION_DAYS: i64 = 14;

pub struct AppState {
    pub db: Db,
    pub jwt_secret: Vec<u8>,
    pub hub: live::Hub,
    pub streams: stream::Streams,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub port: std::sync::atomic::AtomicU16,
    /// HTTPS port (0 = not available).
    pub https_port: std::sync::atomic::AtomicU16,
    pub gui: bool,
    /// Vision module (Python service for training and computer vision).
    pub vision: Arc<vision::Vision>,
    /// «Visión en vivo»: suggestions from the camera that records the match.
    pub live_vision: livevision::LiveVision,
}
pub type St = Arc<AppState>;

pub fn router(state: St) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/brand", get(brand))
        .nest("/auth", auth::routes())
        .nest("/users", users::routes())
        .nest("/seasons", seasons::routes())
        .nest("/teams", teams::routes())
        .nest("/players", players::routes())
        .nest("/dashboard", dashboard::routes())
        .nest("/matches", matches::routes())
        .nest("/live", live::routes())
        .nest("/system", system::routes())
        .merge(video::routes())
        .nest("/vision", vision::routes())
        .fallback(|| async { ApiError::new(404, "No encontrado") });
    Router::new()
        .nest("/api", api)
        .fallback(static_files)
        .layer(middleware::from_fn(json_only))
        .layer(middleware::from_fn(log_failures))
        .with_state(state)
}

async fn health(State(s): State<St>) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let _: i64 = c.query_row("SELECT 1", [], |r| r.get(0))?;
    Ok(Json(json!({ "ok": true })))
}

/// Official logo files: the user's data folder (no rebuild needed) or files built into the app.
async fn brand(State(s): State<St>) -> Json<Value> {
    let user_dir = s.data_dir.join("brand");
    let find = |names: &[&str]| {
        names.iter().find(|n| user_dir.join(n).is_file() || WEB.get_file(format!("brand/{n}")).is_some()).map(|n| format!("/brand/{n}"))
    };
    Json(json!({ "main": find(&["logo.svg", "logo.png"]), "onDark": find(&["logo-on-dark.svg", "logo-on-dark.png"]) }))
}

/// CSRF defence in depth (the cookie is also SameSite=Strict): state-changing requests with a body must be JSON.
async fn json_only(req: Request, next: Next) -> Response {
    let mutating = matches!(*req.method(), Method::POST | Method::PUT | Method::PATCH | Method::DELETE);
    let has_body = req.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).map_or(false, |v| v != "0")
        || req.headers().contains_key(header::TRANSFER_ENCODING);
    let ctype = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let is_json = ctype.starts_with("application/json");
    // Raw video chunks are accepted only on the upload route.
    let path = req.uri().path();
    let video_chunk = ctype.starts_with("application/octet-stream") && path.starts_with("/api/videos/") && path.ends_with("/content");
    // Vision uploads (videos, dataset zips) are multipart; those routes require the `x-vision: 1` header instead.
    let vision = path.starts_with("/api/vision/") && req.headers().get("x-vision").and_then(|v| v.to_str().ok()) == Some("1");
    if mutating && has_body && !is_json && !video_chunk && !vision {
        return ApiError::new(415, "Se requiere un cuerpo JSON").into_response();
    }
    next.run(req).await
}

async fn log_failures(req: Request, next: Next) -> Response {
    let (method, path) = (req.method().clone(), req.uri().path().to_string());
    let res = next.run(req).await;
    if res.status().is_server_error() {
        crate::monitor::global().error("http", &format!("{method} {path} → {}", res.status().as_u16()));
    }
    res
}

/// Parse a JSON body (empty → {}), returning the same 400 the Node server gives for bad JSON.
pub fn body(b: &Bytes) -> ApiResult<Value> {
    if b.is_empty() { return Ok(json!({})); }
    serde_json::from_slice(b).map_err(|_| ApiError::new(400, "Datos no válidos"))
}

pub fn created(v: Value) -> Response { (StatusCode::CREATED, Json(v)).into_response() }

pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|p| {
        let (k, v) = p.trim().split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

// ───────── Authenticated user ─────────
#[derive(Clone, Debug)]
pub struct User {
    pub id: String,
    pub org_id: String,
    pub email: String,
    pub display_name: String,
    pub role: String,
}
impl User {
    pub fn can_edit(&self) -> bool { self.role == "admin" || self.role == "analyst" }
    pub fn require_editor(&self) -> ApiResult<()> {
        if self.can_edit() { Ok(()) } else { Err(ApiError::forbidden("Tu rol no permite editar")) }
    }
    pub fn require_admin(&self) -> ApiResult<()> {
        if self.role == "admin" { Ok(()) } else { Err(ApiError::forbidden("Se requiere rol de administrador")) }
    }
    pub fn json(&self) -> Value {
        json!({ "id": self.id, "orgId": self.org_id, "email": self.email, "displayName": self.display_name, "role": self.role })
    }
}

/// Load the signed-in user from the session cookie (re-read from the DB every request so role changes apply at once).
pub fn session_user(s: &AppState, headers: &HeaderMap) -> ApiResult<User> {
    let token = cookie(headers, SESSION_COOKIE).ok_or_else(ApiError::unauthorized)?;
    let sub = auth::verify_session(&s.jwt_secret, &token).ok_or_else(ApiError::unauthorized)?;
    let c = db::lock(&s.db);
    c.query_row("SELECT id, org_id, email, display_name, role FROM users WHERE id = ?1", [&sub], |r| {
        Ok(User { id: r.get(0)?, org_id: r.get(1)?, email: r.get(2)?, display_name: r.get(3)?, role: r.get(4)? })
    })
    .map_err(|_| ApiError::unauthorized())
}

impl FromRequestParts<St> for User {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, s: &St) -> Result<Self, Self::Rejection> {
        session_user(s, &parts.headers)
    }
}

// ───────── Embedded web app ─────────
async fn static_files(State(s): State<St>, req: Request) -> Response {
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return ApiError::new(404, "No encontrado").into_response();
    }
    let path = req.uri().path().trim_start_matches('/');
    // User-supplied brand assets (official logo) take precedence and need no rebuild.
    if let Some(name) = path.strip_prefix("brand/") {
        if !name.contains("..") && !name.contains('/') && !name.contains('\\') {
            if let Ok(bytes) = std::fs::read(s.data_dir.join("brand").join(name)) {
                return file_response(name, bytes.into(), false);
            }
        }
    }
    if let Some(f) = WEB.get_file(path).filter(|_| !path.is_empty()) {
        return file_response(path, Body::from(f.contents()), path.starts_with("assets/"));
    }
    let looks_like_file = path.rsplit('/').next().map_or(false, |seg| seg.contains('.'));
    if looks_like_file {
        return ApiError::new(404, "No encontrado").into_response();
    }
    // Single-page app: every other route returns index.html.
    match WEB.get_file("index.html") {
        Some(f) => file_response("index.html", Body::from(f.contents()), false),
        None => (StatusCode::INTERNAL_SERVER_ERROR, "web app missing from build").into_response(),
    }
}

fn file_response(name: &str, body: Body, immutable: bool) -> Response {
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let cache = if immutable { "public, max-age=31536000, immutable" } else { "no-cache" };
    ([(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, cache.to_string())], body).into_response()
}
