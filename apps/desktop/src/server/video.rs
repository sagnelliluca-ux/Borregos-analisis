//! Video analysis API (same contract as apps/api/src/routes/video.ts): videos, resumable chunked
//! upload, HTTP Range streaming, sync points, analysis data, settings, clips, playlists, exports.
use super::{
    auth::verify_device, body, created, error::{ApiError, ApiResult}, media, session_user,
    validate::{is_uuid, V},
    St,
};
use crate::db::{self, new_id, now, I, J, S};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
    Json, Router,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::collections::HashMap;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

const CHUNK_MAX: usize = 32 * 1024 * 1024;

struct Who { org_id: String, user_id: Option<String>, can_write: bool, device_match: Option<String> }

fn who(s: &St, headers: &HeaderMap, q: &HashMap<String, String>) -> ApiResult<Who> {
    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).map(str::to_string);
    if let Some(token) = bearer.or_else(|| q.get("token").cloned()) {
        let p = verify_device(&s.jwt_secret, &token).ok_or_else(|| ApiError::new(401, "La sesión del dispositivo caducó. Únete de nuevo."))?;
        if p.typ != "device" { return Err(ApiError::unauthorized()); }
        let c = db::lock(&s.db);
        let ok: Option<(Option<String>, Option<String>, String)> = c.query_row(
            "SELECT d.revoked_at, s.revoked_at, s.expires_at FROM match_devices d JOIN live_sessions s ON s.match_id = d.match_id WHERE d.match_id = ?1 AND d.device_id = ?2",
            (&p.mid, &p.did), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
        return match ok {
            Some((None, None, exp)) if exp > now() => Ok(Who { org_id: p.org, user_id: None, can_write: false, device_match: Some(p.mid) }),
            _ => Err(ApiError::new(401, "El organizador cerró el acceso a este partido. Únete de nuevo.")),
        };
    }
    let u = session_user(s, headers)?;
    Ok(Who { can_write: u.can_edit(), org_id: u.org_id, user_id: Some(u.id), device_match: None })
}
/// Staff editor, or a phone joined to the match acting as its camera (live recordings of its own match only).
fn recorder(s: &St, headers: &HeaderMap) -> ApiResult<Who> {
    let w = who(s, headers, &HashMap::new())?;
    if w.user_id.is_some() && !w.can_write { return Err(ApiError::forbidden("Tu rol no permite editar")); }
    Ok(w)
}
fn device_recording_only(w: &Who, v: &Value) -> ApiResult<()> {
    if w.user_id.is_none() && v["source"] != "recording" { return Err(ApiError::forbidden("Este dispositivo solo puede subir su grabación")); }
    Ok(())
}

fn staff(s: &St, headers: &HeaderMap, write: bool) -> ApiResult<Who> {
    let w = who(s, headers, &HashMap::new())?;
    if w.user_id.is_none() { return Err(ApiError::forbidden("Solo el cuerpo técnico puede hacer esto")); }
    if write && !w.can_write { return Err(ApiError::forbidden("Tu rol no permite editar")); }
    Ok(w)
}

const VIDEO_COLS: &str = "v.id, v.match_id, v.label, v.source, v.url, v.file_name, v.mime, v.size_bytes, v.status, v.duration_ms, v.origin_ms, v.offset_ms, v.created_at,
  (SELECT COALESCE(json_group_array(json_object('opId', x.op_id, 'mediaMs', x.video_ms)), '[]') FROM (SELECT op_id, video_ms FROM video_sync_points WHERE video_id = v.id ORDER BY video_ms) x)";
const VIDEO_SPEC: &[(&str, db::K)] = &[("id", S), ("matchId", S), ("label", S), ("source", S), ("url", S), ("fileName", S), ("mime", S), ("sizeBytes", I),
    ("status", S), ("durationMs", I), ("originMs", I), ("offsetMs", I), ("createdAt", S), ("syncPoints", J)];
const CLIP_COLS: &str = "c.id, c.video_id, c.match_id, c.action_ref, c.start_ms, c.end_ms, c.title, c.player_id, c.skill, c.tags, c.notes, c.created_at";
const CLIP_SPEC: &[(&str, db::K)] = &[("id", S), ("videoId", S), ("matchId", S), ("opId", S), ("startMs", I), ("endMs", I), ("title", S), ("playerId", S),
    ("skill", S), ("tags", J), ("notes", S), ("createdAt", S)];
const PL_COLS: &str = "id, name, description, items, settings, created_at, updated_at";
const PL_SPEC: &[(&str, db::K)] = &[("id", S), ("name", S), ("description", S), ("items", J), ("settings", J), ("createdAt", S), ("updatedAt", S)];
const EXP_COLS: &str = "id, title, status, progress, items, size_bytes, error, created_at, finished_at";

fn exp_row(c: &rusqlite::Connection, id: &str, org: &str) -> ApiResult<Option<Value>> {
    let mut v = db::one(c, &format!("SELECT {EXP_COLS} FROM video_exports WHERE id = ?1 AND org_id = ?2"), (id, org),
        &[("id", S), ("title", S), ("status", S), ("progress", S), ("items", J), ("sizeBytes", I), ("error", S), ("createdAt", S), ("finishedAt", S)])?;
    if let Some(x) = v.as_mut() {
        let p: f64 = c.query_row("SELECT progress FROM video_exports WHERE id = ?1", [id], |r| r.get(0)).unwrap_or(0.0);
        x["progress"] = json!(p);
    }
    Ok(v)
}

pub fn routes() -> Router<St> {
    Router::new()
        .route("/time", get(|| async { Json(json!({ "now": chrono::Utc::now().timestamp_millis() })) }))
        .route("/videos", get(list_videos).post(create_video))
        .route("/videos/{id}", patch(update_video).delete(delete_video))
        .route("/videos/{id}/content", put(upload_chunk).layer(DefaultBodyLimit::max(CHUNK_MAX)))
        .route("/videos/{id}/finalize", post(finalize))
        .route("/videos/{id}/stream", get(stream))
        .route("/videos/{id}/sync/{op}", put(put_sync).delete(delete_sync))
        .route("/analysis/data", get(analysis_data))
        .route("/analysis/settings", get(get_settings).put(put_settings))
        .route("/clips", get(list_clips).post(create_clip))
        .route("/clips/{id}", patch(update_clip).delete(delete_clip))
        .route("/playlists", get(list_playlists).post(create_playlist))
        .route("/playlists/{id}", patch(update_playlist).delete(delete_playlist))
        .route("/exports", get(list_exports).post(create_export))
        .route("/exports/capabilities", get(capabilities))
        .route("/exports/{id}", get(get_export).delete(delete_export))
        .route("/exports/{id}/file", get(export_file))
}

fn video_dir(s: &St) -> std::path::PathBuf { s.data_dir.join("videos") }
fn file_of(s: &St, id: &str) -> std::path::PathBuf { video_dir(s).join(format!("{id}.bin")) }
fn export_path(s: &St, id: &str) -> std::path::PathBuf { s.data_dir.join("exports").join(format!("{id}.mp4")) }

fn load_video(s: &St, w: &Who, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) { return Err(ApiError::not_found("Video")); }
    let c = db::lock(&s.db);
    let mut spec = VIDEO_SPEC.to_vec();
    spec.push(("orgId", S));
    let v = db::one(&c, &format!("SELECT {VIDEO_COLS}, v.org_id FROM videos v WHERE v.id = ?1"), [id], &spec)?.ok_or_else(|| ApiError::not_found("Video"))?;
    if v["orgId"] != w.org_id.as_str() || w.device_match.as_deref().map_or(false, |m| v["matchId"] != m) { return Err(ApiError::not_found("Video")); }
    let mut v = v;
    v.as_object_mut().unwrap().remove("orgId");
    Ok(v)
}

// ───────────── Videos ─────────────
async fn list_videos(State(s): State<St>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let w = who(&s, &headers, &q)?;
    let match_id = w.device_match.clone().or_else(|| q.get("matchId").cloned());
    let c = db::lock(&s.db);
    let mut spec = VIDEO_SPEC.to_vec();
    spec.extend_from_slice(&[("matchDate", S), ("competition", S), ("seasonId", S), ("homeName", S), ("awayName", S), ("homeShort", S), ("awayShort", S)]);
    let rows = db::all(&c, &format!("SELECT {VIDEO_COLS}, m.scheduled_at, m.competition, m.season_id, h.name, a.name, h.short_name, a.short_name
        FROM videos v JOIN matches m ON m.id = v.match_id JOIN teams h ON h.id = m.home_team_id JOIN teams a ON a.id = m.away_team_id
        WHERE v.org_id = ?1 AND (?2 IS NULL OR v.match_id = ?2) ORDER BY m.scheduled_at DESC, v.created_at"), (&w.org_id, &match_id), &spec)?;
    Ok(Json(json!({ "videos": rows })))
}

async fn create_video(State(s): State<St>, headers: HeaderMap, b: Bytes) -> ApiResult<Response> {
    let w = recorder(&s, &headers)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let match_id = v.uuid("matchId");
    let label = if v.has("label") { v.s("label", 1, 80) } else { "Video principal".into() };
    let source = v.one_of("source", &["upload", "recording", "url"]);
    let file_name = v.so("fileName", 255);
    let mime = v.so("mime", 100);
    let url = v.so("url", 2000);
 let origin = v.int_opt("originMs", 1, i64::MAX);
    // Phone camera: this recording part is also streamed live (when a stream is armed for the match).
    let stream = v.bo("stream").unwrap_or(false);
    let has_audio = v.bo("hasAudio").unwrap_or(true);
    if w.user_id.is_none() && (source != "recording" || w.device_match.as_deref() != Some(match_id.as_str())) {
        return Err(ApiError::forbidden("Este dispositivo solo puede grabar su partido"));
    }
    if source == "url" && !url.as_deref().map_or(false, |u| u.starts_with("http://") || u.starts_with("https://")) { v.custom("url", "Falta la dirección del video"); }
    v.finish()?;
    let id = new_id();
    {
        let c = db::lock(&s.db);
        if !db::exists(&c, "SELECT 1 FROM matches WHERE id = ?1 AND org_id = ?2", (&match_id, &w.org_id))? { return Err(ApiError::not_found("Partido")); }
        let fname = file_name.clone().or_else(|| if source == "url" { url.clone() } else { None }).unwrap_or_else(|| format!("{label}.webm"));
        c.execute("INSERT INTO videos(id, org_id, match_id, label, source, url, file_name, mime, status, origin_ms, created_by, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            rusqlite::params![&id, &w.org_id, &match_id, &label, &source, &url, &fname, &mime, if source == "url" { "ready" } else { "uploading" }, origin, &w.user_id, now()])?;
    }
    if source != "url" {
        tokio::fs::create_dir_all(video_dir(&s)).await.map_err(|e| ApiError::new(500, e.to_string()))?;
        tokio::fs::write(file_of(&s, &id), b"").await.map_err(|e| ApiError::new(500, e.to_string()))?;
    }
    crate::monitor::global().info("video", &format!("Video añadido: «{label}» ({source})"));
    // A camera recording a match with «Visión en vivo» on: the vision session follows this recording.
    if source == "recording" { tokio::spawn(super::livevision::LiveVision::recording_started(s.clone(), match_id.clone(), id.clone())); }
    let streaming = if stream && source == "recording" {
        super::stream::Streams::attach(&s, &match_id, &id, mime.as_deref().unwrap_or("video/webm"), has_audio).await
    } else { false };
    Ok(created(json!({ "video": load_video(&s, &w, &id)?, "streaming": streaming })))
}

/// Resumable chunked upload: each chunk says where it starts; a mismatch returns the size to resume from.
async fn upload_chunk(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = recorder(&s, &headers)?;
    let offset: u64 = q.get("offset").and_then(|o| o.parse().ok()).ok_or_else(|| ApiError::new(400, "Datos no válidos"))?;
    let v = load_video(&s, &w, &id)?;
    device_recording_only(&w, &v)?;
    if v["source"] == "url" { return Err(ApiError::new(400, "Este video es una dirección externa")); }
    if v["status"] != "uploading" { return Err(ApiError::new(409, "El video ya está cerrado")); }
    if b.is_empty() { return Err(ApiError::new(400, "Bloque vacío")); }
    let path = file_of(&s, &id);
    let size = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
    if offset != size { return Err(ApiError::new(409, "Posición de bloque incorrecta").with_details(json!({ "sizeBytes": size }))); }
    let mut f = tokio::fs::OpenOptions::new().append(true).open(&path).await.map_err(|e| ApiError::new(500, e.to_string()))?;
    f.write_all(&b).await.map_err(|e| ApiError::new(500, e.to_string()))?;
    f.flush().await.ok();
    s.streams.feed(&id, b.clone());
    let new_size = size + b.len() as u64;
    db::lock(&s.db).execute("UPDATE videos SET size_bytes = ?2 WHERE id = ?1", (&id, new_size as i64))?;
    Ok(Json(json!({ "sizeBytes": new_size })))
}

async fn finalize(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = recorder(&s, &headers)?;
    let b = body(&b)?;
    let mut vv = V::new(&b);
    let client_duration = vv.int_opt("durationMs", 0, i64::MAX);
    vv.finish()?;
    let v = load_video(&s, &w, &id)?;
    device_recording_only(&w, &v)?;
    super::stream::Streams::video_ended(&s, &id);
    // Before the remux rewrites the file: the live vision session takes what is left of it.
    super::livevision::LiveVision::recording_ended(&s, &id).await;
    if v["source"] == "url" { return Ok(Json(json!({ "video": v }))); }
    let path = file_of(&s, &id);
    if tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0) == 0 { return Err(ApiError::new(400, "El video está vacío")); }
    db::lock(&s.db).execute("UPDATE videos SET status = 'processing' WHERE id = ?1", [&id])?;
    let mut duration = client_duration;
    if let Some((bin, _)) = media::ffmpeg(&s.data_dir).await {
        if v["source"] == "recording" { media::remux_recording(&bin, &path).await; }
        if let Some(d) = media::probe(&bin, &path).await.duration_ms { duration = Some(d); }
    }
    let size = tokio::fs::metadata(&path).await.map(|m| m.len() as i64).unwrap_or(0);
    db::lock(&s.db).execute("UPDATE videos SET status = 'ready', duration_ms = ?2, size_bytes = ?3 WHERE id = ?1", (&id, duration, size))?;
    crate::monitor::global().info("video", &format!("Video listo: «{}»", v["label"].as_str().unwrap_or("")));
    Ok(Json(json!({ "video": load_video(&s, &w, &id)? })))
}

async fn update_video(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = recorder(&s, &headers)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let label = if v.has("label") { Some(v.s("label", 1, 80)) } else { None };
    let offset = v.int_opt("offsetMs", -3_600_000, 3_600_000);
    let duration = v.int_opt("durationMs", 0, i64::MAX);
    let origin_set = b.get("originMs").is_some();
    let origin = v.int_opt("originMs", 1, i64::MAX);
    v.finish()?;
    device_recording_only(&w, &load_video(&s, &w, &id)?)?;
    // A camera only sets its own start time.
    let (label, offset) = if w.user_id.is_none() { (None, None) } else { (label, offset) };
    db::lock(&s.db).execute(
        "UPDATE videos SET label = COALESCE(?2, label), offset_ms = COALESCE(?3, offset_ms), duration_ms = COALESCE(?4, duration_ms),
           origin_ms = CASE WHEN ?5 THEN ?6 ELSE origin_ms END WHERE id = ?1",
        rusqlite::params![&id, &label, offset, duration, origin_set, origin])?;
    Ok(Json(json!({ "video": load_video(&s, &w, &id)? })))
}

async fn delete_video(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let v = load_video(&s, &w, &id)?;
    db::lock(&s.db).execute("DELETE FROM videos WHERE id = ?1", [&id])?;
    let _ = tokio::fs::remove_file(file_of(&s, &id)).await;
    // Its vision results (detections, calibration) live next to it.
    let _ = tokio::fs::remove_dir_all(video_dir(&s).join(format!("{id}.vision"))).await;
    crate::monitor::global().info("video", &format!("Video eliminado: «{}» (los eventos del partido no cambian)", v["label"].as_str().unwrap_or("")));
    Ok(Json(json!({ "ok": true })))
}

/// HTTP Range streaming: only the requested bytes are read, so long matches never load into memory.
async fn stream(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Response> {
    let w = who(&s, &headers, &q)?;
    let v = load_video(&s, &w, &id)?;
    if v["source"] == "url" {
        return Ok((StatusCode::FOUND, [(header::LOCATION, v["url"].as_str().unwrap_or("").to_string())]).into_response());
    }
    send_range(&headers, &file_of(&s, &id), v["mime"].as_str().unwrap_or("video/mp4"), None).await
}

async fn send_range(headers: &HeaderMap, path: &std::path::Path, mime: &str, download_name: Option<&str>) -> ApiResult<Response> {
    let mut f = tokio::fs::File::open(path).await.map_err(|_| ApiError::not_found("Archivo"))?;
    let size = f.metadata().await.map(|m| m.len()).unwrap_or(0);
    let range = headers.get(header::RANGE).and_then(|r| r.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).map(str::to_string);
    let mut builder = Response::builder().header(header::ACCEPT_RANGES, "bytes").header(header::CONTENT_TYPE, mime).header(header::CACHE_CONTROL, "private, max-age=3600");
    if let Some(name) = download_name {
        let enc: String = name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        builder = builder.header(header::CONTENT_DISPOSITION, format!("attachment; filename*=UTF-8''{enc}"));
    }
    let parsed = range.and_then(|r| {
        let (a, b) = r.split_once('-')?;
        match (a.parse::<u64>().ok(), b.parse::<u64>().ok()) {
            (Some(start), end) => Some((start, end.unwrap_or(size.saturating_sub(1)))),
            (None, Some(suffix)) => Some((size.saturating_sub(suffix), size.saturating_sub(1))),
            _ => None,
        }
    });
    let Some((start, end)) = parsed.filter(|_| size > 0) else {
        let stream = tokio_util::io::ReaderStream::new(f);
        return Ok(builder.header(header::CONTENT_LENGTH, size).body(Body::from_stream(stream)).unwrap());
    };
    if start >= size || start > end {
        return Ok(Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{size}")).body(Body::empty()).unwrap());
    }
    let end = end.min(size - 1);
    f.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| ApiError::new(500, e.to_string()))?;
    let stream = tokio_util::io::ReaderStream::new(f.take(end - start + 1));
    Ok(builder.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
        .header(header::CONTENT_LENGTH, end - start + 1).body(Body::from_stream(stream)).unwrap())
}

// ───────────── Synchronization points ─────────────
async fn put_sync(State(s): State<St>, headers: HeaderMap, Path((id, op)): Path<(String, String)>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let media_ms = v.int("mediaMs", 0, i64::MAX);
    v.finish()?;
    let video = load_video(&s, &w, &id)?;
    {
        let c = db::lock(&s.db);
        if !db::exists(&c, "SELECT 1 FROM match_ops WHERE id = ?1 AND match_id = ?2", (&op, video["matchId"].as_str().unwrap_or("")))? {
            return Err(ApiError::new(400, "El evento no pertenece al partido de este video"));
        }
        c.execute("INSERT INTO video_sync_points(video_id, op_id, video_ms, created_at) VALUES (?1,?2,?3,?4)
            ON CONFLICT (video_id, op_id) DO UPDATE SET video_ms = excluded.video_ms", (&id, &op, media_ms, now()))?;
    }
    Ok(Json(json!({ "video": load_video(&s, &w, &id)? })))
}

async fn delete_sync(State(s): State<St>, headers: HeaderMap, Path((id, op)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    load_video(&s, &w, &id)?;
    db::lock(&s.db).execute("DELETE FROM video_sync_points WHERE video_id = ?1 AND op_id = ?2", (&id, &op))?;
    Ok(Json(json!({ "video": load_video(&s, &w, &id)? })))
}

// ───────────── Analysis data ─────────────
async fn analysis_data(State(s): State<St>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let w = who(&s, &headers, &q)?;
    let mut ids: Vec<String> = q.get("matchIds").map(|x| x.split(',').filter(|x| !x.is_empty()).map(str::to_string).collect()).unwrap_or_default();
    if ids.iter().any(|x| !is_uuid(x)) { return Err(ApiError::new(400, "Identificador no válido")); }
    if let Some(m) = &w.device_match { ids = vec![m.clone()]; }
    let season = q.get("seasonId").cloned().filter(|x| is_uuid(x));
    let c = db::lock(&s.db);
    let ids_json = serde_json::to_string(&ids).unwrap();
    let mut spec = super::matches::MATCH_SPEC.to_vec();
    spec.push(("dictionary", J));
    let matches = db::all(&c, &format!(
        "SELECT {}, d.definition FROM {} LEFT JOIN coding_dictionaries d ON d.id = m.dictionary_id
         WHERE m.org_id = ?1 AND (json_array_length(?2) = 0 OR m.id IN (SELECT value FROM json_each(?2))) AND (?3 IS NULL OR m.season_id = ?3)
         AND (json_array_length(?2) > 0 OR m.status IN ('live','finished')) ORDER BY m.scheduled_at DESC LIMIT 100",
        super::matches::MATCH_COLS, super::matches::MATCH_FROM), (&w.org_id, &ids_json, &season), &spec)?;
    let mut out = vec![];
    for mut m in matches {
        let mid = m["id"].as_str().unwrap().to_string();
        let ops = db::all(&c, &format!("SELECT {} FROM match_ops WHERE match_id = ?1 ORDER BY server_seq", super::dashboard::OP_COLS), [&mid], super::dashboard::OP_SPEC)?;
        let videos = db::all(&c, &format!("SELECT {VIDEO_COLS} FROM videos v WHERE v.match_id = ?1 AND v.status = 'ready' ORDER BY v.created_at"), [&mid], VIDEO_SPEC)?;
        let (home, away, season_id) = (m["homeTeamId"].as_str().unwrap().to_string(), m["awayTeamId"].as_str().unwrap().to_string(), m["seasonId"].as_str().map(str::to_string));
        let players = db::all(&c,
            "SELECT p.id, p.first_name, p.last_name, p.primary_position,
               (SELECT r.jersey_number FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN (?2, ?3) AND (?4 IS NULL OR r.season_id = ?4) ORDER BY r.is_active DESC LIMIT 1),
               (SELECT r.team_id FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN (?2, ?3) ORDER BY r.is_active DESC LIMIT 1)
             FROM players p WHERE p.org_id = ?1 AND EXISTS (SELECT 1 FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN (?2, ?3))",
            (&w.org_id, &home, &away, &season_id),
            &[("playerId", S), ("firstName", S), ("lastName", S), ("position", S), ("jerseyNumber", I), ("teamId", S)])?;
        let dictionary = m.as_object_mut().unwrap().remove("dictionary").unwrap_or(Value::Null);
        m["rules"] = json!({ "bestOf": m["bestOf"], "setPoints": m["setPoints"], "tiebreakPoints": m["tiebreakPoints"] });
        m["dictionary"] = dictionary;
        out.push(json!({ "match": m, "ops": ops, "videos": videos, "players": players }));
    }
    Ok(Json(json!({ "matches": out })))
}

async fn get_settings(State(s): State<St>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let w = who(&s, &headers, &q)?;
    let t: Option<String> = db::lock(&s.db).query_row("SELECT timing FROM analysis_settings WHERE org_id = ?1", [&w.org_id], |r| r.get(0)).optional()?;
    Ok(Json(json!({ "timing": t.and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(json!({})) })))
}

fn valid_timing(t: &Value) -> bool {
    let Some(o) = t.as_object() else { return false };
    let num = |v: &Value, max: i64| v.as_i64().map_or(false, |n| (0..=max).contains(&n)) && v.is_i64();
    o.iter().all(|(k, v)| match k.as_str() {
        "delayMs" => v.as_object().map_or(false, |m| m.iter().all(|(sk, x)| sk.len() <= 32 && num(x, 20_000))),
        "preRollMs" | "postRollMs" => v.as_object().map_or(false, |m| m.iter().all(|(sk, x)| sk.len() <= 32 && num(x, 30_000))),
        "defaultDelayMs" => num(v, 20_000),
        "defaultPreRollMs" | "defaultPostRollMs" => num(v, 30_000),
        _ => false,
    })
}

async fn put_settings(State(s): State<St>, headers: HeaderMap, b: Bytes) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let timing = b.get("timing").cloned().unwrap_or(Value::Null);
    if !valid_timing(&timing) { return Err(ApiError::new(400, "Datos no válidos").with_details(json!([{ "path": "timing", "message": "Formato no válido" }]))); }
    db::lock(&s.db).execute("INSERT INTO analysis_settings(org_id, timing, updated_at) VALUES (?1,?2,?3)
        ON CONFLICT (org_id) DO UPDATE SET timing = excluded.timing, updated_at = excluded.updated_at", (&w.org_id, timing.to_string(), now()))?;
    Ok(Json(json!({ "timing": timing })))
}

// ───────────── Clips (references to the original video; nothing is duplicated) ─────────────
fn tags(v: &mut V, b: &Value) -> Option<Vec<String>> {
    match b.get("tags") {
        None | Some(Value::Null) => None,
        Some(Value::Array(a)) if a.len() <= 20 && a.iter().all(|t| t.as_str().map_or(false, |x| !x.trim().is_empty() && x.chars().count() <= 32)) =>
            Some(a.iter().map(|t| t.as_str().unwrap().trim().to_string()).collect()),
        _ => { v.custom("tags", "Formato no válido"); None }
    }
}

async fn list_clips(State(s): State<St>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let w = who(&s, &headers, &q)?;
    let match_id = w.device_match.clone().or_else(|| q.get("matchId").cloned());
    let c = db::lock(&s.db);
    Ok(Json(json!({ "clips": db::all(&c, &format!("SELECT {CLIP_COLS} FROM video_clips c WHERE c.org_id = ?1 AND (?2 IS NULL OR c.match_id = ?2) ORDER BY c.created_at DESC"), (&w.org_id, &match_id), CLIP_SPEC)? })))
}

async fn create_clip(State(s): State<St>, headers: HeaderMap, b: Bytes) -> ApiResult<Response> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let video_id = v.uuid("videoId");
    let op = v.uuid_opt("opId");
    let start = v.int("startMs", 0, i64::MAX);
    let end = v.int("endMs", 1, i64::MAX);
    let title = v.s("title", 1, 120);
    let player = v.uuid_opt("playerId");
    let skill = v.so("skill", 32);
    let tg = tags(&mut v, &b).unwrap_or_default();
    let notes = v.so("notes", 2000);
    if end <= start { v.custom("endMs", "El final debe ser posterior al inicio"); }
    v.finish()?;
    let video = load_video(&s, &w, &video_id)?;
    let id = new_id();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO video_clips(id, org_id, match_id, video_id, action_ref, start_ms, end_ms, title, player_id, skill, tags, notes, created_by, created_at)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        rusqlite::params![&id, &w.org_id, video["matchId"].as_str(), &video_id, &op, start, end, &title, &player, &skill, serde_json::to_string(&tg).unwrap(), &notes, &w.user_id, now()])?;
    Ok(created(json!({ "clip": db::one(&c, &format!("SELECT {CLIP_COLS} FROM video_clips c WHERE c.id = ?1"), [&id], CLIP_SPEC)? })))
}

async fn update_clip(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let title = if v.has("title") { Some(v.s("title", 1, 120)) } else { None };
    let start = v.int_opt("startMs", 0, i64::MAX);
    let end = v.int_opt("endMs", 1, i64::MAX);
    let tg = tags(&mut v, &b);
    let notes_set = b.get("notes").is_some();
    let notes = v.so("notes", 2000);
    let player_set = b.get("playerId").is_some();
    let player = v.uuid_opt("playerId");
    v.finish()?;
    let c = db::lock(&s.db);
    let n = c.execute(
        "UPDATE video_clips SET title = COALESCE(?3, title), start_ms = COALESCE(?4, start_ms), end_ms = COALESCE(?5, end_ms), tags = COALESCE(?6, tags),
           notes = CASE WHEN ?7 THEN ?8 ELSE notes END, player_id = CASE WHEN ?9 THEN ?10 ELSE player_id END
         WHERE id = ?1 AND org_id = ?2 AND COALESCE(?5, end_ms) > COALESCE(?4, start_ms)",
        rusqlite::params![&id, &w.org_id, &title, start, end, tg.map(|t| serde_json::to_string(&t).unwrap()), notes_set, &notes, player_set, &player])?;
    if n == 0 { return Err(ApiError::not_found("Clip")); }
    Ok(Json(json!({ "clip": db::one(&c, &format!("SELECT {CLIP_COLS} FROM video_clips c WHERE c.id = ?1"), [&id], CLIP_SPEC)? })))
}

async fn delete_clip(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let n = db::lock(&s.db).execute("DELETE FROM video_clips WHERE id = ?1 AND org_id = ?2", (&id, &w.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Clip")); }
    Ok(Json(json!({ "ok": true })))
}

// ───────────── Playlists ─────────────
fn playlist_items(v: &mut V, b: &Value) -> Option<Value> {
    let arr = match b.get("items") { None => return None, Some(Value::Array(a)) if a.len() <= 500 => a, _ => { v.custom("items", "Formato no válido"); return None; } };
    let mut out = vec![];
    for it in arr {
        let ok = match it.get("kind").and_then(|k| k.as_str()) {
            Some("action") => it.get("matchId").and_then(|x| x.as_str()).map_or(false, is_uuid) && it.get("opId").and_then(|x| x.as_str()).map_or(false, is_uuid),
            Some("clip") => it.get("clipId").and_then(|x| x.as_str()).map_or(false, is_uuid),
            _ => false,
        };
        if !ok { v.custom("items", "Elemento no válido"); return None; }
        out.push(match it["kind"].as_str() { Some("action") => json!({ "kind": "action", "matchId": it["matchId"], "opId": it["opId"] }), _ => json!({ "kind": "clip", "clipId": it["clipId"] }) });
    }
    Some(Value::Array(out))
}
fn playlist_settings(v: &mut V, b: &Value) -> Option<Value> {
    let o = match b.get("settings") { None => return None, Some(Value::Object(o)) => o, _ => { v.custom("settings", "Formato no válido"); return None; } };
    let mut out = serde_json::Map::new();
    for (k, x) in o {
        let ok = match k.as_str() {
            "gapMs" => x.as_i64().map_or(false, |n| (0..=10_000).contains(&n)),
            "loop" => x.is_boolean(),
            "speed" => x.as_f64().map_or(false, |n| (0.25..=4.0).contains(&n)),
            _ => false,
        };
        if !ok { v.custom("settings", "Formato no válido"); return None; }
        out.insert(k.clone(), x.clone());
    }
    Some(Value::Object(out))
}

async fn list_playlists(State(s): State<St>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, false)?;
    let c = db::lock(&s.db);
    Ok(Json(json!({ "playlists": db::all(&c, &format!("SELECT {PL_COLS} FROM playlists WHERE org_id = ?1 ORDER BY updated_at DESC"), [&w.org_id], PL_SPEC)? })))
}

async fn create_playlist(State(s): State<St>, headers: HeaderMap, b: Bytes) -> ApiResult<Response> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let name = v.s("name", 1, 120);
    let desc = v.so("description", 2000);
    let items = playlist_items(&mut v, &b);
    if items.is_none() && b.get("items").is_none() { v.custom("items", "Campo obligatorio"); }
    let settings = playlist_settings(&mut v, &b).unwrap_or(json!({}));
    v.finish()?;
    let id = new_id();
    let t = now();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO playlists(id, org_id, name, description, items, settings, created_by, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?8)",
        rusqlite::params![&id, &w.org_id, &name, &desc, items.unwrap_or(json!([])).to_string(), settings.to_string(), &w.user_id, &t])?;
    Ok(created(json!({ "playlist": db::one(&c, &format!("SELECT {PL_COLS} FROM playlists WHERE id = ?1"), [&id], PL_SPEC)? })))
}

async fn update_playlist(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let name = if v.has("name") { Some(v.s("name", 1, 120)) } else { None };
    let desc = v.so("description", 2000);
    let items = playlist_items(&mut v, &b);
    let settings = playlist_settings(&mut v, &b);
    v.finish()?;
    let c = db::lock(&s.db);
    let n = c.execute("UPDATE playlists SET name = COALESCE(?3, name), description = COALESCE(?4, description), items = COALESCE(?5, items),
        settings = COALESCE(?6, settings), updated_at = ?7 WHERE id = ?1 AND org_id = ?2",
        rusqlite::params![&id, &w.org_id, &name, &desc, items.map(|x| x.to_string()), settings.map(|x| x.to_string()), now()])?;
    if n == 0 { return Err(ApiError::not_found("Lista")); }
    Ok(Json(json!({ "playlist": db::one(&c, &format!("SELECT {PL_COLS} FROM playlists WHERE id = ?1"), [&id], PL_SPEC)? })))
}

async fn delete_playlist(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let n = db::lock(&s.db).execute("DELETE FROM playlists WHERE id = ?1 AND org_id = ?2", (&id, &w.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Lista")); }
    Ok(Json(json!({ "ok": true })))
}

// ───────────── Export (generated only on request) ─────────────
async fn capabilities(State(s): State<St>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    staff(&s, &headers, false)?;
    let f = media::ffmpeg(&s.data_dir).await;
    Ok(Json(json!({ "ffmpeg": f.is_some(), "version": f.map(|x| x.1) })))
}

async fn list_exports(State(s): State<St>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, false)?;
    let c = db::lock(&s.db);
    let ids: Vec<String> = c.prepare("SELECT id FROM video_exports WHERE org_id = ?1 ORDER BY created_at DESC LIMIT 50")?
        .query_map([&w.org_id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let rows: Vec<Value> = ids.iter().filter_map(|id| exp_row(&c, id, &w.org_id).ok().flatten()).collect();
    Ok(Json(json!({ "exports": rows })))
}

async fn get_export(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, false)?;
    let c = db::lock(&s.db);
    Ok(Json(json!({ "export": exp_row(&c, &id, &w.org_id)?.ok_or_else(|| ApiError::not_found("Exportación"))? })))
}

async fn create_export(State(s): State<St>, headers: HeaderMap, b: Bytes) -> ApiResult<Response> {
    let w = staff(&s, &headers, true)?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let title = v.s("title", 1, 120);
    let items = b.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    if items.is_empty() || items.len() > 300 { v.custom("items", "Entre 1 y 300 tramos"); }
    v.finish()?;
    let Some((bin, _)) = media::ffmpeg(&s.data_dir).await else {
        return Err(ApiError::new(503, "La exportación necesita FFmpeg, que no está disponible en este equipo"));
    };
    let mut segments = vec![];
    let mut clean = vec![];
    for it in &items {
        let vid = it.get("videoId").and_then(|x| x.as_str()).filter(|x| is_uuid(x)).ok_or_else(|| ApiError::new(400, "Datos no válidos"))?;
        let (start, end) = (it.get("startMs").and_then(|x| x.as_i64()).unwrap_or(-1), it.get("endMs").and_then(|x| x.as_i64()).unwrap_or(-1));
        if start < 0 || end <= start { return Err(ApiError::new(400, "Cada tramo debe terminar después de empezar")); }
        let video = load_video(&s, &w, vid)?;
        if video["source"] == "url" || video["status"] != "ready" { return Err(ApiError::new(400, format!("El video «{}» no se puede exportar", video["label"].as_str().unwrap_or("")))); }
        segments.push(media::Segment { file: file_of(&s, vid), start_ms: start, end_ms: end });
        clean.push(json!({ "videoId": vid, "startMs": start, "endMs": end, "label": it.get("label").and_then(|x| x.as_str()).map(|x| x.chars().take(200).collect::<String>()) }));
    }
    let id = new_id();
    let job = {
        let c = db::lock(&s.db);
        c.execute("INSERT INTO video_exports(id, org_id, title, items, created_by, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
            (&id, &w.org_id, &title, Value::Array(clean).to_string(), &w.user_id, now()))?;
        exp_row(&c, &id, &w.org_id)?
    };
    let (st, eid) = (s.clone(), id.clone());
    tokio::spawn(async move {
        let _guard = media::EXPORT_LOCK.lock().await; // one export at a time: CPU stays free for live scouting
        let _ = db::lock(&st.db).execute("UPDATE video_exports SET status = 'running' WHERE id = ?1", [&eid]);
        let out = export_path(&st, &eid);
        let _ = tokio::fs::create_dir_all(out.parent().unwrap()).await;
        let db2 = st.db.clone();
        let e2 = eid.clone();
        let r = media::export_compilation(&bin, &segments, &out, move |p| { let _ = db::lock(&db2).execute("UPDATE video_exports SET progress = ?2 WHERE id = ?1", (&e2, p)); }).await;
        match r {
            Ok(()) => {
                let size = tokio::fs::metadata(&out).await.map(|m| m.len() as i64).unwrap_or(0);
                let _ = db::lock(&st.db).execute("UPDATE video_exports SET status = 'done', progress = 1, size_bytes = ?2, finished_at = ?3 WHERE id = ?1", (&eid, size, now()));
                crate::monitor::global().info("export", &format!("Compilación lista ({} tramos)", segments.len()));
            }
            Err(e) => {
                let _ = db::lock(&st.db).execute("UPDATE video_exports SET status = 'error', error = ?2, finished_at = ?3 WHERE id = ?1", (&eid, e.chars().take(500).collect::<String>(), now()));
                crate::monitor::global().error("export", &format!("Exportación fallida: {e}"));
            }
        }
    });
    Ok((StatusCode::ACCEPTED, Json(json!({ "export": job }))).into_response())
}

async fn export_file(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Response> {
    let w = staff(&s, &headers, false)?;
    let row: Option<(String, String)> = db::lock(&s.db).query_row("SELECT title, status FROM video_exports WHERE id = ?1 AND org_id = ?2", (&id, &w.org_id),
        |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let Some((title, status)) = row.filter(|r| r.1 == "done") else { return Err(ApiError::not_found("Exportación")); };
    let _ = status;
    let clean: String = title.chars().filter(|c| c.is_alphanumeric() || " _-".contains(*c)).collect::<String>().trim().to_string();
    let name = format!("{}.mp4", if clean.is_empty() { "compilacion".into() } else { clean });
    send_range(&headers, &export_path(&s, &id), "video/mp4", Some(&name)).await
}

async fn delete_export(State(s): State<St>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = staff(&s, &headers, true)?;
    let n = db::lock(&s.db).execute("DELETE FROM video_exports WHERE id = ?1 AND org_id = ?2 AND status IN ('done','error')", (&id, &w.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Exportación")); }
    let _ = tokio::fs::remove_file(export_path(&s, &id)).await;
    Ok(Json(json!({ "ok": true })))
}

