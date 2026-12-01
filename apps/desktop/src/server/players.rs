use super::{body, created, error::{ApiError, ApiResult}, validate::{V, POSITIONS}, St, User};
use crate::db::{self, new_id, now, B, I, J, S};
use axum::{body::Bytes, extract::{Path, Query, State}, response::Response, routing::get, Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;

const COLS: &str = "p.id, p.first_name, p.last_name, p.birth_date, p.height_cm, p.dominant_hand, p.primary_position, p.notes, p.created_at, p.archived_at";
const SPEC: &[(&str, db::K)] = &[("id", S), ("firstName", S), ("lastName", S), ("birthDate", S), ("heightCm", I), ("dominantHand", S),
    ("primaryPosition", S), ("notes", S), ("createdAt", S), ("archivedAt", S)];

pub fn routes() -> Router<St> {
    Router::new().route("/", get(list).post(create)).route("/{id}", get(get_one).patch(update))
}

struct PlayerIn { first: String, last: String, birth: Option<String>, height: Option<i64>, hand: Option<String>, pos: String, notes: Option<String> }
fn parse(v: &mut V) -> PlayerIn {
    let hand = v.so("dominantHand", 1);
    if let Some(h) = &hand { if h != "R" && h != "L" { v.custom("dominantHand", "Opción no válida") } }
    PlayerIn {
        first: v.s("firstName", 1, 60), last: v.s("lastName", 1, 60), birth: v.date_opt("birthDate"),
        height: v.int_opt("heightCm", 120, 250), hand, pos: v.one_of("primaryPosition", POSITIONS), notes: v.so("notes", 2000),
    }
}

async fn list(State(s): State<St>, u: User, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let include = q.get("includeArchived").map_or(false, |v| v == "true");
    let search = q.get("q").map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
    let pos = q.get("position").filter(|p| POSITIONS.contains(&p.as_str())).cloned();
    let season = q.get("seasonId").cloned();
    let c = db::lock(&s.db);
    let mut spec = SPEC.to_vec();
    spec.push(("teams", J));
    let players = db::all(&c, &format!(
        "SELECT {COLS},
           (SELECT json_group_array(json_object('teamId', x.tid, 'teamShort', x.short, 'teamColor', x.color, 'jerseyNumber', x.jersey, 'seasonId', x.sid))
              FROM (SELECT t.id tid, t.short_name short, t.color color, r.jersey_number jersey, r.season_id sid
                    FROM team_roster r JOIN teams t ON t.id = r.team_id
                    WHERE r.player_id = p.id AND r.is_active = 1 AND (?5 IS NULL OR r.season_id = ?5) ORDER BY t.name) x)
         FROM players p
         WHERE p.org_id = ?1 AND (?2 OR p.archived_at IS NULL)
           AND (?3 IS NULL OR (p.first_name || ' ' || p.last_name) LIKE '%' || ?3 || '%')
           AND (?4 IS NULL OR p.primary_position = ?4)
         ORDER BY lower(p.last_name), lower(p.first_name)"),
        (&u.org_id, include, &search, &pos, &season), &spec)?;
    Ok(Json(json!({ "players": players })))
}

async fn create(State(s): State<St>, u: User, b: Bytes) -> ApiResult<Response> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let p = parse(&mut v);
    v.finish()?;
    let id = new_id();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO players(id, org_id, first_name, last_name, birth_date, height_cm, dominant_hand, primary_position, notes, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        rusqlite::params![&id, &u.org_id, &p.first, &p.last, &p.birth, &p.height, &p.hand, &p.pos, &p.notes, now()])?;
    Ok(created(json!({ "player": db::one(&c, &format!("SELECT {COLS} FROM players p WHERE p.id = ?1"), [&id], SPEC)? })))
}

async fn get_one(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let player = db::one(&c, &format!("SELECT {COLS} FROM players p WHERE p.id = ?1 AND p.org_id = ?2"), (&id, &u.org_id), SPEC)?.ok_or_else(|| ApiError::not_found("Jugador"))?;
    let memberships = db::all(&c,
        "SELECT r.id, r.team_id, t.name, t.short_name, t.color, r.season_id, s.name, r.jersey_number, r.position, r.is_captain, r.is_active
         FROM team_roster r JOIN teams t ON t.id = r.team_id JOIN seasons s ON s.id = r.season_id
         WHERE r.player_id = ?1 ORDER BY s.starts_on DESC, t.name", [&id],
        &[("id", S), ("teamId", S), ("teamName", S), ("teamShort", S), ("teamColor", S), ("seasonId", S), ("seasonName", S), ("jerseyNumber", I), ("position", S), ("isCaptain", B), ("isActive", B)])?;
    let scouted = db::count(&c, "SELECT count(DISTINCT o.match_id) FROM match_ops o WHERE o.op_type = 'action' AND json_extract(o.payload, '$.playerId') = ?1", [&id])?;
    Ok(Json(json!({ "player": player, "memberships": memberships, "scoutedMatches": scouted })))
}

async fn update(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let p = parse(&mut v);
    let archived = v.bo("archived");
    v.finish()?;
    let c = db::lock(&s.db);
    let n = c.execute(
        "UPDATE players SET first_name=?3, last_name=?4, birth_date=?5, height_cm=?6, dominant_hand=?7, primary_position=?8, notes=?9,
           archived_at = CASE WHEN ?10 IS NULL THEN archived_at WHEN ?10 THEN COALESCE(archived_at, ?11) ELSE NULL END
         WHERE id=?1 AND org_id=?2",
        rusqlite::params![&id, &u.org_id, &p.first, &p.last, &p.birth, &p.height, &p.hand, &p.pos, &p.notes, archived, now()])?;
    if n == 0 { return Err(ApiError::not_found("Jugador")); }
    Ok(Json(json!({ "player": db::one(&c, &format!("SELECT {COLS} FROM players p WHERE p.id = ?1"), [&id], SPEC)? })))
}
