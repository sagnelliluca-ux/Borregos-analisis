use super::{body, created, error::{ApiError, ApiResult}, teams::assert_owned, validate::V, St, User};
use crate::db::{self, new_id, now, B, I, S};
use axum::{body::Bytes, extract::{Path, State}, response::Response, routing::get, Json, Router};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

pub const MATCH_COLS: &str = "m.id, m.season_id, m.home_team_id, m.away_team_id, m.scheduled_at, m.venue, m.competition, m.best_of, m.set_points,
  m.tiebreak_points, m.status, m.dictionary_id, h.name, h.short_name, h.color, a.name, a.short_name, a.color, h.is_own_team, a.is_own_team";
pub const MATCH_FROM: &str = "matches m JOIN teams h ON h.id = m.home_team_id JOIN teams a ON a.id = m.away_team_id";
pub const MATCH_SPEC: &[(&str, db::K)] = &[("id", S), ("seasonId", S), ("homeTeamId", S), ("awayTeamId", S), ("scheduledAt", S), ("venue", S),
    ("competition", S), ("bestOf", I), ("setPoints", I), ("tiebreakPoints", I), ("status", S), ("dictionaryId", S),
    ("homeName", S), ("homeShort", S), ("homeColor", S), ("awayName", S), ("awayShort", S), ("awayColor", S), ("homeOwn", B), ("awayOwn", B)];

const DEFAULT_DICTIONARY: &str = include_str!("../../assets/default-dictionary.json");

/// The org's default dictionary row, created from the built-in definition the first time it is needed.
fn ensure_default_dictionary(c: &Connection, org: &str) -> ApiResult<String> {
    if let Some(id) = c.query_row("SELECT id FROM coding_dictionaries WHERE org_id = ?1 AND is_default = 1", [org], |r| r.get::<_, String>(0)).optional()? {
        return Ok(id);
    }
    let def: Value = serde_json::from_str(DEFAULT_DICTIONARY).expect("embedded dictionary");
    let id = new_id();
    c.execute("INSERT INTO coding_dictionaries(id, org_id, name, version, definition, is_default, created_at) VALUES (?1,?2,?3,?4,?5,1,?6)",
        (&id, org, def["name"].as_str().unwrap_or("Diccionario"), def["version"].as_i64().unwrap_or(1), DEFAULT_DICTIONARY, now()))?;
    Ok(id)
}

pub fn routes() -> Router<St> {
    Router::new().route("/", get(list).post(create)).route("/{id}", get(get_one).delete(remove))
}

async fn list(State(s): State<St>, u: User) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let mut spec = MATCH_SPEC.to_vec();
    spec.push(("opCount", I));
    let rows = db::all(&c, &format!("SELECT {MATCH_COLS}, (SELECT count(*) FROM match_ops o WHERE o.match_id = m.id) FROM {MATCH_FROM}
        WHERE m.org_id = ?1 ORDER BY m.scheduled_at DESC LIMIT 200"), [&u.org_id], &spec)?;
    Ok(Json(json!({ "matches": rows })))
}

async fn create(State(s): State<St>, u: User, b: Bytes) -> ApiResult<Response> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let home = v.uuid("homeTeamId");
    let away = v.uuid("awayTeamId");
    let season = v.uuid_opt("seasonId");
    let at = v.datetime("scheduledAt");
    let venue = v.so("venue", 120);
    let competition = v.so("competition", 120);
    let best_of = v.int_or("bestOf", 1, 5, 5);
    if ![1, 3, 5].contains(&best_of) { v.custom("bestOf", "Opción no válida") }
    let set_points = v.int_or("setPoints", 5, 50, 25);
    let tiebreak = v.int_or("tiebreakPoints", 5, 50, 15);
    if !home.is_empty() && home == away { v.custom("awayTeamId", "Local y visitante deben ser equipos distintos") }
    v.finish()?;
    if tiebreak > set_points { return Err(ApiError::new(400, "Los puntos del set decisivo no pueden superar a los de un set normal")); }
    let c = db::lock(&s.db);
    assert_owned(&c, "teams", &home, &u.org_id, "Equipo")?;
    assert_owned(&c, "teams", &away, &u.org_id, "Equipo")?;
    if let Some(sid) = &season { assert_owned(&c, "seasons", sid, &u.org_id, "Temporada")?; }
    let dict = ensure_default_dictionary(&c, &u.org_id)?;
    let id = new_id();
    c.execute("INSERT INTO matches(id, org_id, season_id, home_team_id, away_team_id, scheduled_at, venue, competition, best_of, set_points, tiebreak_points, dictionary_id, created_by, created_at)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        rusqlite::params![&id, &u.org_id, &season, &home, &away, &at, &venue, &competition, best_of, set_points, tiebreak, &dict, &u.id, now()])?;
    crate::monitor::global().info("matches", &format!("Partido creado ({id})"));
    Ok(created(json!({ "match": db::one(&c, &format!("SELECT {MATCH_COLS} FROM {MATCH_FROM} WHERE m.id = ?1"), [&id], MATCH_SPEC)? })))
}

async fn get_one(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let m = db::one(&c, &format!("SELECT {MATCH_COLS} FROM {MATCH_FROM} WHERE m.id = ?1 AND m.org_id = ?2"), (&id, &u.org_id), MATCH_SPEC)?
        .ok_or_else(|| ApiError::not_found("Partido"))?;
    Ok(Json(json!({ "match": m })))
}

/// Only matches without recorded events can be deleted.
async fn remove(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let c = db::lock(&s.db);
    if db::exists(&c, "SELECT 1 FROM match_ops WHERE match_id = ?1", [&id])? {
        return Err(ApiError::new(409, "El partido tiene eventos registrados y no se puede eliminar"));
    }
    let n = c.execute("DELETE FROM matches WHERE id = ?1 AND org_id = ?2", (&id, &u.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Partido")); }
    Ok(Json(json!({ "ok": true })))
}
