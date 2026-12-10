//! Dashboard data. Match results are NOT computed here: the event logs of played matches are
//! returned and the client replays them with the shared domain reducer (same as every device).
use super::{error::ApiResult, St, User};
use crate::db::{self, B, I, J, S};
use axum::{extract::State, routing::get, Json, Router};
use serde_json::{json, Value};

pub fn routes() -> Router<St> { Router::new().route("/", get(dashboard)) }

pub const OP_SPEC: &[(&str, db::K)] = &[("id", S), ("deviceId", S), ("deviceSeq", I), ("createdAt", S), ("serverSeq", I), ("payload", J)];
pub const OP_COLS: &str = "id, device_id, device_seq, client_created_at, server_seq, payload";

async fn dashboard(State(s): State<St>, u: User) -> ApiResult<Json<Value>> {
    let org = &u.org_id;
    let c = db::lock(&s.db);
    let counts = json!({
        "teams": db::count(&c, "SELECT count(*) FROM teams WHERE org_id=?1 AND archived_at IS NULL", [org])?,
        "players": db::count(&c, "SELECT count(*) FROM players WHERE org_id=?1 AND archived_at IS NULL", [org])?,
        "matches": db::count(&c, "SELECT count(*) FROM matches WHERE org_id=?1", [org])?,
        "analyzedMatches": db::count(&c, "SELECT count(*) FROM matches WHERE org_id=?1 AND status IN ('live','finished')", [org])?,
    });
    let season = db::one(&c, "SELECT id, name, starts_on, ends_on FROM seasons WHERE org_id=?1
        ORDER BY (date('now') BETWEEN starts_on AND ends_on) DESC, starts_on DESC LIMIT 1", [org],
        &[("id", S), ("name", S), ("startsOn", S), ("endsOn", S)])?;
    let teams = db::all(&c, "SELECT t.id, t.name, t.short_name, t.color, t.is_own_team,
        (SELECT count(*) FROM team_roster r WHERE r.team_id = t.id AND r.is_active = 1)
        FROM teams t WHERE t.org_id=?1 AND t.archived_at IS NULL ORDER BY t.is_own_team DESC, t.name COLLATE NOCASE LIMIT 8", [org],
        &[("id", S), ("name", S), ("shortName", S), ("color", S), ("isOwnTeam", B), ("rosterSize", I)])?;
    let since = (chrono::Utc::now() - chrono::Duration::hours(6)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    // Up to 30: the app shows the first 5 of the working season (any season can be the selected one).
    let upcoming = db::all(&c, "SELECT m.id, m.scheduled_at, m.competition, m.venue, h.name, a.name, h.color, a.color, m.season_id
        FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
        WHERE m.org_id=?1 AND m.status='scheduled' AND m.scheduled_at >= ?2 ORDER BY m.scheduled_at LIMIT 30", (org, &since),
        &[("id", S), ("scheduledAt", S), ("competition", S), ("venue", S), ("homeName", S), ("awayName", S), ("homeColor", S), ("awayColor", S), ("seasonId", S)])?;
    let mut played = db::all(&c, "SELECT m.id, m.scheduled_at, m.competition, m.status, m.season_id, m.best_of, m.set_points, m.tiebreak_points,
          h.name, a.name, h.short_name, a.short_name, h.color, a.color, h.is_own_team, a.is_own_team, d.definition
        FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id LEFT JOIN coding_dictionaries d ON d.id = m.dictionary_id
        WHERE m.org_id=?1 AND m.status IN ('live','finished') ORDER BY m.scheduled_at DESC LIMIT 100", [org],
        &[("id", S), ("scheduledAt", S), ("competition", S), ("status", S), ("seasonId", S), ("bestOf", I), ("setPoints", I), ("tiebreakPoints", I),
          ("homeName", S), ("awayName", S), ("homeShort", S), ("awayShort", S), ("homeColor", S), ("awayColor", S), ("homeOwn", B), ("awayOwn", B), ("dictionary", J)])?;
    for m in played.iter_mut() {
        let ops = db::all(&c, &format!("SELECT {OP_COLS} FROM match_ops WHERE match_id = ?1 ORDER BY server_seq"), [m["id"].as_str().unwrap()], OP_SPEC)?;
        m["ops"] = Value::Array(ops);
    }
    Ok(Json(json!({ "counts": counts, "currentSeason": season, "teams": teams, "upcomingMatches": upcoming, "played": played })))
}
