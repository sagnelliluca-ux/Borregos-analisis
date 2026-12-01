//! Port of packages/domain/src/lineup.ts `validateLineup` (same codes and messages).
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub struct RosterLite { pub player_id: String, pub jersey: i64, pub position: String, pub active: bool }

fn opposite(slot: usize) -> usize { ((slot + 2) % 6) + 1 }

pub fn validate(slots: &[Option<String>; 6], liberos: &[String], roster: &[RosterLite]) -> Vec<Value> {
    let mut issues = vec![];
    let issue = |level: &str, code: &str, message: String| json!({ "level": level, "code": code, "message": message });
    let by_id: HashMap<&str, &RosterLite> = roster.iter().map(|r| (r.player_id.as_str(), r)).collect();
    let mut used: HashSet<&str> = HashSet::new();
    for s in 1..=6usize {
        let Some(id) = slots[s - 1].as_deref() else { issues.push(issue("error", "slot_empty", format!("La posición {s} está vacía"))); continue; };
        let Some(r) = by_id.get(id) else { issues.push(issue("error", "not_in_roster", format!("Posición {s}: el jugador no está en la plantilla"))); continue; };
        if !r.active { issues.push(issue("error", "inactive", format!("#{} no está activo en la plantilla", r.jersey))) }
        if used.contains(id) { issues.push(issue("error", "duplicate", format!("#{} aparece más de una vez", r.jersey))) }
        if r.position == "libero" { issues.push(issue("error", "libero_in_six", format!("#{} es líbero y no puede estar entre los seis iniciales", r.jersey))) }
        used.insert(id);
    }
    if liberos.len() > 2 { issues.push(issue("error", "too_many_liberos", "Se pueden designar como máximo dos líberos".into())) }
    let mut libs: HashSet<&str> = HashSet::new();
    for id in liberos {
        let Some(r) = by_id.get(id.as_str()) else { issues.push(issue("error", "libero_not_in_roster", "El líbero no está en la plantilla".into())); continue; };
        if used.contains(id.as_str()) { issues.push(issue("error", "libero_in_six", format!("#{} no puede ser titular y líbero a la vez", r.jersey))) }
        if libs.contains(id.as_str()) { issues.push(issue("error", "duplicate_libero", format!("#{} está designado dos veces como líbero", r.jersey))) }
        libs.insert(id);
    }
    if !issues.iter().any(|i| i["level"] == "error") {
        let pos = |s: usize| slots[s - 1].as_deref().and_then(|id| by_id.get(id)).map(|r| r.position.as_str());
        let setters: Vec<usize> = (1..=6).filter(|&s| pos(s) == Some("setter")).collect();
        if setters.is_empty() { issues.push(issue("warning", "no_setter", "No hay colocador entre los seis iniciales".into())) }
        if setters.len() == 1 {
            let o = opposite(setters[0]);
            if pos(o).map_or(false, |p| p != "opposite") {
                issues.push(issue("warning", "setter_opposite", format!("El jugador frente al colocador (posición {o}) no es opuesto")))
            }
        }
        let mbs: Vec<usize> = (1..=6).filter(|&s| pos(s) == Some("middle_blocker")).collect();
        if mbs.len() == 2 && opposite(mbs[0]) != mbs[1] {
            issues.push(issue("warning", "middles_adjacent", "Los centrales no están enfrentados".into()))
        }
    }
    issues
}
