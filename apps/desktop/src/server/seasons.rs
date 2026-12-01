use super::{body, created, error::{ApiError, ApiResult}, validate::V, St, User};
use crate::db::{self, new_id, now, S};
use axum::{body::Bytes, extract::{Path, State}, response::Response, routing::{get, patch}, Json, Router};
use serde_json::{json, Value};

const COLS: &str = "id, name, starts_on, ends_on";
const SPEC: &[(&str, db::K)] = &[("id", S), ("name", S), ("startsOn", S), ("endsOn", S)];

pub fn routes() -> Router<St> {
    Router::new().route("/", get(list).post(create)).route("/{id}", patch(update).delete(remove))
}

fn parse(b: &Value) -> ApiResult<(String, String, String)> {
    let mut v = V::new(b);
    let name = v.s("name", 1, 60);
    let starts = v.date("startsOn");
    let ends = v.date("endsOn");
    if !starts.is_empty() && !ends.is_empty() && ends < starts { v.custom("endsOn", "La temporada debe terminar después de empezar") }
    v.finish()?;
    Ok((name, starts, ends))
}

async fn list(State(s): State<St>, u: User) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    Ok(Json(json!({ "seasons": db::all(&c, &format!("SELECT {COLS} FROM seasons WHERE org_id = ?1 ORDER BY starts_on DESC"), [&u.org_id], SPEC)? })))
}

async fn create(State(s): State<St>, u: User, b: Bytes) -> ApiResult<Response> {
    u.require_editor()?;
    let (name, starts, ends) = parse(&body(&b)?)?;
    let id = new_id();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO seasons(id, org_id, name, starts_on, ends_on, created_at) VALUES (?1,?2,?3,?4,?5,?6)", (&id, &u.org_id, &name, &starts, &ends, now()))?;
    Ok(created(json!({ "season": db::one(&c, &format!("SELECT {COLS} FROM seasons WHERE id = ?1"), [&id], SPEC)? })))
}

async fn update(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let (name, starts, ends) = parse(&body(&b)?)?;
    let c = db::lock(&s.db);
    let n = c.execute("UPDATE seasons SET name=?3, starts_on=?4, ends_on=?5 WHERE id=?1 AND org_id=?2", (&id, &u.org_id, &name, &starts, &ends))?;
    if n == 0 { return Err(ApiError::not_found("Temporada")); }
    Ok(Json(json!({ "season": db::one(&c, &format!("SELECT {COLS} FROM seasons WHERE id = ?1"), [&id], SPEC)? })))
}

/// Seasons with rosters or matches cannot be deleted: that would silently destroy history.
async fn remove(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let c = db::lock(&s.db);
    let used = db::count(&c, "SELECT (SELECT count(*) FROM team_roster WHERE season_id=?1) + (SELECT count(*) FROM matches WHERE season_id=?1)", [&id])?;
    if used > 0 { return Err(ApiError::new(409, "La temporada tiene plantillas o partidos y no se puede eliminar")); }
    let n = c.execute("DELETE FROM seasons WHERE id=?1 AND org_id=?2", (&id, &u.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Temporada")); }
    Ok(Json(json!({ "ok": true })))
}
