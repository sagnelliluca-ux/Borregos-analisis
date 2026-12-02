use super::{body, created, error::{ApiError, ApiResult}, lineup, validate::{V, POSITIONS}, St, User};
use crate::db::{self, new_id, now, B, I, S};
use axum::{body::Bytes, extract::{Path, Query, State}, response::Response, routing::{get, patch}, Json, Router};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;

const TEAM_COLS: &str = "t.id, t.name, t.short_name, t.club, t.category, t.is_own_team, t.color, t.created_at, t.archived_at";
const TEAM_SPEC: &[(&str, db::K)] = &[("id", S), ("name", S), ("shortName", S), ("club", S), ("category", S), ("isOwnTeam", B), ("color", S), ("createdAt", S), ("archivedAt", S)];
const ROSTER_COLS: &str = "r.id, r.season_id, r.player_id, r.jersey_number, r.position, r.is_captain, r.is_active, p.first_name, p.last_name, p.height_cm, p.dominant_hand";
const ROSTER_SPEC: &[(&str, db::K)] = &[("id", S), ("seasonId", S), ("playerId", S), ("jerseyNumber", I), ("position", S), ("isCaptain", B), ("isActive", B),
    ("firstName", S), ("lastName", S), ("heightCm", I), ("dominantHand", S)];

pub fn routes() -> Router<St> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/{id}", get(get_one).patch(update))
        .route("/{id}/roster", get(roster).post(add_entry))
        .route("/{id}/roster/{entry}", patch(patch_entry).delete(delete_entry))
        .route("/{id}/lineup", get(get_lineup).put(put_lineup).delete(clear_lineup))
}

pub fn assert_owned(c: &Connection, table: &str, id: &str, org: &str, label: &str) -> ApiResult<()> {
    if db::exists(c, &format!("SELECT 1 FROM {table} WHERE id = ?1 AND org_id = ?2"), (id, org))? { Ok(()) } else { Err(ApiError::not_found(label)) }
}

struct TeamIn { name: String, short: String, club: Option<String>, category: Option<String>, own: bool, color: String }
fn parse_team(v: &mut V) -> TeamIn {
    TeamIn {
        name: v.s("name", 1, 80),
        short: v.s("shortName", 1, 4).to_uppercase(),
        club: v.so("club", 80),
        category: v.so("category", 60),
        own: v.boolean_or("isOwnTeam", false),
        color: v.color("color", "#3b82f6"),
    }
}

async fn list(State(s): State<St>, u: User, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let include = q.get("includeArchived").map_or(false, |v| v == "true");
    let season = q.get("seasonId").cloned();
    let c = db::lock(&s.db);
    let mut spec = TEAM_SPEC.to_vec();
    spec.push(("rosterSize", I));
    let teams = db::all(&c, &format!(
        "SELECT {TEAM_COLS}, (SELECT count(*) FROM team_roster r WHERE r.team_id = t.id AND r.is_active = 1 AND (?3 IS NULL OR r.season_id = ?3))
         FROM teams t WHERE t.org_id = ?1 AND (?2 OR t.archived_at IS NULL) ORDER BY t.is_own_team DESC, t.name COLLATE NOCASE"),
        (&u.org_id, include, &season), &spec)?;
    Ok(Json(json!({ "teams": teams })))
}

async fn create(State(s): State<St>, u: User, b: Bytes) -> ApiResult<Response> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let t = parse_team(&mut v);
    v.finish()?;
    let id = new_id();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO teams(id, org_id, name, short_name, club, category, is_own_team, color, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        (&id, &u.org_id, &t.name, &t.short, &t.club, &t.category, t.own, &t.color, now()))?;
    Ok(created(json!({ "team": db::one(&c, &format!("SELECT {TEAM_COLS} FROM teams t WHERE t.id = ?1"), [&id], TEAM_SPEC)? })))
}

async fn get_one(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let t = db::one(&c, &format!("SELECT {TEAM_COLS} FROM teams t WHERE t.id = ?1 AND t.org_id = ?2"), (&id, &u.org_id), TEAM_SPEC)?.ok_or_else(|| ApiError::not_found("Equipo"))?;
    Ok(Json(json!({ "team": t })))
}

async fn update(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let t = parse_team(&mut v);
    let archived = v.bo("archived");
    v.finish()?;
    let c = db::lock(&s.db);
    let n = c.execute(
        "UPDATE teams SET name=?3, short_name=?4, club=?5, category=?6, is_own_team=?7, color=?8,
           archived_at = CASE WHEN ?9 IS NULL THEN archived_at WHEN ?9 THEN COALESCE(archived_at, ?10) ELSE NULL END
         WHERE id=?1 AND org_id=?2",
        rusqlite::params![&id, &u.org_id, &t.name, &t.short, &t.club, &t.category, t.own, &t.color, archived, now()])?;
    if n == 0 { return Err(ApiError::not_found("Equipo")); }
    Ok(Json(json!({ "team": db::one(&c, &format!("SELECT {TEAM_COLS} FROM teams t WHERE t.id = ?1"), [&id], TEAM_SPEC)? })))
}

// ───── Roster ─────
fn season_param(q: &HashMap<String, String>) -> ApiResult<String> {
    match q.get("seasonId") {
        Some(sid) if super::validate::is_uuid(sid) => Ok(sid.clone()),
        _ => Err(ApiError::new(400, "Datos no válidos").with_details(json!([{ "path": "seasonId", "message": "Identificador no válido" }]))),
    }
}

pub fn load_roster(c: &Connection, team: &str, season: &str) -> ApiResult<Vec<Value>> {
    Ok(db::all(c, &format!("SELECT {ROSTER_COLS} FROM team_roster r JOIN players p ON p.id = r.player_id
        WHERE r.team_id = ?1 AND r.season_id = ?2 ORDER BY r.is_active DESC, r.jersey_number"), (team, season), ROSTER_SPEC)?)
}

fn entry_json(c: &Connection, entry: &str) -> ApiResult<Value> {
    db::one(c, &format!("SELECT {ROSTER_COLS} FROM team_roster r JOIN players p ON p.id = r.player_id WHERE r.id = ?1"), [entry], ROSTER_SPEC)?
        .ok_or_else(|| ApiError::not_found("Registro de plantilla"))
}

async fn roster(State(s): State<St>, u: User, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let season = season_param(&q)?;
    let c = db::lock(&s.db);
    assert_owned(&c, "teams", &id, &u.org_id, "Equipo")?;
    assert_owned(&c, "seasons", &season, &u.org_id, "Temporada")?;
    Ok(Json(json!({ "roster": load_roster(&c, &id, &season)? })))
}

async fn add_entry(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Response> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let season = v.uuid("seasonId");
    let player = v.uuid("playerId");
    let jersey = v.int("jerseyNumber", 0, 99);
    let position = v.one_of("position", POSITIONS);
    let captain = v.boolean_or("isCaptain", false);
    v.finish()?;
    let mut c = db::lock(&s.db);
    let tx = c.transaction()?;
    assert_owned(&tx, "teams", &id, &u.org_id, "Equipo")?;
    assert_owned(&tx, "seasons", &season, &u.org_id, "Temporada")?;
    assert_owned(&tx, "players", &player, &u.org_id, "Jugador")?;
    if captain { tx.execute("UPDATE team_roster SET is_captain = 0 WHERE team_id = ?1 AND season_id = ?2", (&id, &season))?; }
    let entry = new_id();
    tx.execute("INSERT INTO team_roster(id, team_id, season_id, player_id, jersey_number, position, is_captain, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        (&entry, &id, &season, &player, jersey, &position, captain, now()))?;
    let e = entry_json(&tx, &entry)?;
    tx.commit()?;
    Ok(created(json!({ "entry": e })))
}

fn drop_from_lineup(c: &Connection, team: &str, season: &str, player: &str) -> rusqlite::Result<()> {
    c.execute("DELETE FROM team_default_lineups WHERE team_id=?1 AND season_id=?2 AND player_id=?3", (team, season, player))?;
    c.execute("DELETE FROM team_default_liberos WHERE team_id=?1 AND season_id=?2 AND player_id=?3", (team, season, player))?;
    Ok(())
}

async fn patch_entry(State(s): State<St>, u: User, Path((id, entry)): Path<(String, String)>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let jersey = v.int_opt("jerseyNumber", 0, 99);
    let position = v.one_of_opt("position", POSITIONS);
    let captain = v.bo("isCaptain");
    let active = v.bo("isActive");
    v.finish()?;
    let mut c = db::lock(&s.db);
    let tx = c.transaction()?;
    assert_owned(&tx, "teams", &id, &u.org_id, "Equipo")?;
    let (season, player): (String, String) = tx.query_row("SELECT season_id, player_id FROM team_roster WHERE id = ?1 AND team_id = ?2", (&entry, &id), |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?.ok_or_else(|| ApiError::not_found("Registro de plantilla"))?;
    if captain == Some(true) {
        tx.execute("UPDATE team_roster SET is_captain = 0 WHERE team_id = ?1 AND season_id = ?2 AND id <> ?3", (&id, &season, &entry))?;
    }
    tx.execute("UPDATE team_roster SET jersey_number = COALESCE(?2, jersey_number), position = COALESCE(?3, position),
        is_captain = COALESCE(?4, is_captain), is_active = COALESCE(?5, is_active) WHERE id = ?1", (&entry, jersey, &position, captain, active))?;
    if active == Some(false) {
        tx.execute("UPDATE team_roster SET is_captain = 0 WHERE id = ?1", [&entry])?;
        drop_from_lineup(&tx, &id, &season, &player)?;
    }
    let e = entry_json(&tx, &entry)?;
    tx.commit()?;
    Ok(Json(json!({ "entry": e })))
}

async fn delete_entry(State(s): State<St>, u: User, Path((id, entry)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let mut c = db::lock(&s.db);
    let tx = c.transaction()?;
    assert_owned(&tx, "teams", &id, &u.org_id, "Equipo")?;
    let (season, player): (String, String) = tx.query_row("SELECT season_id, player_id FROM team_roster WHERE id = ?1 AND team_id = ?2", (&entry, &id), |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?.ok_or_else(|| ApiError::not_found("Registro de plantilla"))?;
    tx.execute("DELETE FROM team_roster WHERE id = ?1", [&entry])?;
    drop_from_lineup(&tx, &id, &season, &player)?;
    tx.commit()?;
    Ok(Json(json!({ "ok": true })))
}

// ───── Default lineup ─────
fn roster_lite(roster: &[Value]) -> Vec<lineup::RosterLite> {
    roster.iter().map(|r| lineup::RosterLite {
        player_id: r["playerId"].as_str().unwrap_or_default().into(),
        jersey: r["jerseyNumber"].as_i64().unwrap_or(0),
        position: r["position"].as_str().unwrap_or_default().into(),
        active: r["isActive"].as_bool().unwrap_or(false),
    }).collect()
}

pub fn load_lineup(c: &Connection, team: &str, season: &str) -> ApiResult<Value> {
    let mut slots: [Option<String>; 6] = Default::default();
    let mut st = c.prepare_cached("SELECT slot, player_id, role, system FROM team_default_lineups WHERE team_id=?1 AND season_id=?2")?;
    let rows: Vec<(i64, String, Option<String>, Option<String>)> = st.query_map((team, season), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<_, _>>()?;
    let mut roles: HashMap<String, String> = HashMap::new();
    let mut system: Option<String> = None;
    for (slot, pid, role, sys) in &rows {
        if (1..=6).contains(slot) { slots[(*slot - 1) as usize] = Some(pid.clone()); }
        if let Some(r) = role { roles.insert(pid.clone(), r.clone()); }
        if sys.is_some() { system = sys.clone(); }
    }
    let mut st = c.prepare_cached("SELECT player_id FROM team_default_liberos WHERE team_id=?1 AND season_id=?2")?;
    let liberos: Vec<String> = st.query_map((team, season), |r| r.get(0))?.collect::<Result<_, _>>()?;
    let is_set = !rows.is_empty();
    // Re-validate on every read: roster edits may have made a saved lineup invalid.
    let sys = system.clone().unwrap_or_else(|| "5-1".into());
    let issues = if is_set { lineup::validate_with_roles(&slots, &liberos, &roster_lite(&load_roster(c, team, season)?), (!roles.is_empty()).then_some(&roles), &sys) } else { vec![] };
    let slots_json: serde_json::Map<String, Value> = (1..=6).map(|s| (s.to_string(), json!(slots[s - 1]))).collect();
    let roles_json = if roles.is_empty() { Value::Null } else { json!(roles) };
    Ok(json!({ "slots": slots_json, "liberos": liberos, "roles": roles_json, "system": system, "isSet": is_set, "issues": issues }))
}

async fn get_lineup(State(s): State<St>, u: User, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let season = season_param(&q)?;
    let c = db::lock(&s.db);
    assert_owned(&c, "teams", &id, &u.org_id, "Equipo")?;
    assert_owned(&c, "seasons", &season, &u.org_id, "Temporada")?;
    Ok(Json(json!({ "lineup": load_lineup(&c, &id, &season)? })))
}

async fn put_lineup(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let season = v.uuid("seasonId");
    let mut slots: [Option<String>; 6] = Default::default();
    for s in 1..=6usize {
        match b.get("slots").and_then(|x| x.get(s.to_string())) {
            Some(Value::String(pid)) if super::validate::is_uuid(pid) => slots[s - 1] = Some(pid.clone()),
            Some(Value::Null) => {}
            _ => v.custom(&format!("slots.{s}"), "Identificador no válido"),
        }
    }
    let liberos: Vec<String> = match b.get("liberos") {
        Some(Value::Array(a)) if a.len() <= 2 && a.iter().all(|x| x.as_str().map_or(false, super::validate::is_uuid)) => a.iter().map(|x| x.as_str().unwrap().to_string()).collect(),
        Some(Value::Array(a)) if a.len() > 2 => { v.custom("liberos", "Máximo 2 elementos"); vec![] }
        _ => { v.custom("liberos", "Tipo de dato no válido"); vec![] }
    };
    const ROLES: [&str; 6] = ["S", "OPP", "OH1", "OH2", "MB1", "MB2"];
    let roles: HashMap<String, String> = match b.get("roles") {
        None | Some(Value::Null) => HashMap::new(),
        Some(Value::Object(o)) if o.iter().all(|(k, x)| super::validate::is_uuid(k) && x.as_str().map_or(false, |r| ROLES.contains(&r))) =>
            o.iter().map(|(k, x)| (k.clone(), x.as_str().unwrap().to_string())).collect(),
        _ => { v.custom("roles", "Rol no válido"); HashMap::new() }
    };
    let system = match b.get("system") {
        None | Some(Value::Null) => "5-1".to_string(),
        Some(Value::String(x)) if x == "5-1" || x == "custom" => x.clone(),
        _ => { v.custom("system", "Opción no válida"); "5-1".into() }
    };
    if roles.keys().any(|p| !slots.iter().any(|s| s.as_deref() == Some(p.as_str()))) { v.custom("roles", "Los roles solo se asignan a titulares"); }
    v.finish()?;
    let mut c = db::lock(&s.db);
    let tx = c.transaction()?;
    assert_owned(&tx, "teams", &id, &u.org_id, "Equipo")?;
    assert_owned(&tx, "seasons", &season, &u.org_id, "Temporada")?;
    let roster = load_roster(&tx, &id, &season)?;
    let errors: Vec<Value> = lineup::validate_with_roles(&slots, &liberos, &roster_lite(&roster), (!roles.is_empty()).then_some(&roles), &system).into_iter().filter(|i| i["level"] == "error").collect();
    if !errors.is_empty() { return Err(ApiError::new(422, "La alineación no es válida").with_details(Value::Array(errors))); }
    tx.execute("DELETE FROM team_default_lineups WHERE team_id=?1 AND season_id=?2", (&id, &season))?;
    tx.execute("DELETE FROM team_default_liberos WHERE team_id=?1 AND season_id=?2", (&id, &season))?;
    for (i, pid) in slots.iter().enumerate() {
        let role = pid.as_ref().and_then(|p| roles.get(p));
        let sys = (!roles.is_empty()).then_some(&system);
        tx.execute("INSERT INTO team_default_lineups(team_id, season_id, slot, player_id, role, system) VALUES (?1,?2,?3,?4,?5,?6)", (&id, &season, (i + 1) as i64, pid, role, sys))?;
    }
    for pid in &liberos { tx.execute("INSERT INTO team_default_liberos(team_id, season_id, player_id) VALUES (?1,?2,?3)", (&id, &season, pid))?; }
    let l = load_lineup(&tx, &id, &season)?;
    tx.commit()?;
    Ok(Json(json!({ "lineup": l })))
}

async fn clear_lineup(State(s): State<St>, u: User, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    u.require_editor()?;
    let season = season_param(&q)?;
    let c = db::lock(&s.db);
    assert_owned(&c, "teams", &id, &u.org_id, "Equipo")?;
    c.execute("DELETE FROM team_default_lineups WHERE team_id=?1 AND season_id=?2", (&id, &season))?;
    c.execute("DELETE FROM team_default_liberos WHERE team_id=?1 AND season_id=?2", (&id, &season))?;
    Ok(Json(json!({ "ok": true })))
}
