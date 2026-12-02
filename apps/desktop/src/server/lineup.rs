//! Port of packages/domain/src/lineup.ts `validateLineup` (same codes and messages).
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub struct RosterLite { pub player_id: String, pub jersey: i64, pub position: String, pub active: bool }

fn opposite(slot: usize) -> usize { ((slot + 2) % 6) + 1 }

/// Port of rotation.ts `validateRotational` role checks (5-1): each role once, three diagonals.
fn validate_roles(slots: &[Option<String>; 6], roles: &HashMap<String, String>, issues: &mut Vec<Value>) {
    const ROLES: [(&str, &str); 6] = [("S", "Colocador"), ("OPP", "Opuesto"), ("OH1", "Receptor 1"), ("OH2", "Receptor 2"), ("MB1", "Central 1"), ("MB2", "Central 2")];
    let err = |code: &str, message: String| json!({ "level": "error", "code": code, "message": message });
    let slots_of = |r: &str| -> Vec<usize> { (1..=6).filter(|&s| slots[s - 1].as_ref().and_then(|p| roles.get(p)).map(String::as_str) == Some(r)).collect() };
    let before = issues.len();
    for (r, label) in ROLES {
        let n = slots_of(r).len();
        if n != 1 { issues.push(err("role_count", format!("{label}: {}", if n == 0 { "falta asignarlo" } else { "asignado a más de un jugador" }))); }
    }
    if issues.len() > before { return; }
    let one = |r: &str| slots_of(r)[0];
    if opposite(one("S")) != one("OPP") { issues.push(err("setter_opposite", format!("Colocador (P{}) y opuesto (P{}) deben estar en diagonal", one("S"), one("OPP")))); }
    if opposite(one("OH1")) != one("OH2") { issues.push(err("outsides", format!("Los receptores (P{}, P{}) deben estar en diagonal", one("OH1"), one("OH2")))); }
    if opposite(one("MB1")) != one("MB2") { issues.push(err("middles", format!("Los centrales (P{}, P{}) deben estar en diagonal", one("MB1"), one("MB2")))); }
}

pub fn validate_with_roles(slots: &[Option<String>; 6], liberos: &[String], roster: &[RosterLite], roles: Option<&HashMap<String, String>>, system: &str) -> Vec<Value> {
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
    if let Some(roles) = roles {
        if !issues.iter().any(|i| i["level"] == "error") && system != "custom" { validate_roles(slots, roles, &mut issues); }
        return issues;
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
