//! Request validation with zod-like semantics and Spanish messages.
use super::error::ApiError;
use serde_json::{json, Value};

pub struct V<'a> {
    b: &'a Value,
    errs: Vec<(String, String)>,
}

pub const POSITIONS: &[&str] = &["setter", "outside_hitter", "opposite", "middle_blocker", "libero"];
pub const ROLES: &[&str] = &["admin", "analyst", "coach", "viewer"];

pub fn is_uuid(s: &str) -> bool { uuid::Uuid::parse_str(s).is_ok() && s.len() == 36 }
pub fn is_date(s: &str) -> bool { chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() && s.len() == 10 }
pub fn is_email(s: &str) -> bool {
    let mut p = s.split('@');
    matches!((p.next(), p.next(), p.next()), (Some(a), Some(d), None) if !a.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.') && !s.contains(char::is_whitespace))
}
/// ISO date-time with offset → normalized UTC 'YYYY-MM-DDTHH:MM:SS.sssZ'.
pub fn parse_datetime(s: &str) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&chrono::Utc).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
}

impl<'a> V<'a> {
    pub fn new(b: &'a Value) -> Self { Self { b, errs: vec![] } }
    fn err(&mut self, k: &str, m: impl Into<String>) { self.errs.push((k.to_string(), m.into())); }
    fn get(&self, k: &str) -> Option<&'a Value> { self.b.get(k).filter(|v| !v.is_null()) }
    pub fn has(&self, k: &str) -> bool { self.b.get(k).is_some() }

    /// Required trimmed string with length bounds.
    pub fn s(&mut self, k: &str, min: usize, max: usize) -> String {
        match self.get(k) {
            Some(Value::String(s)) => {
                let t = s.trim().to_string();
                let n = t.chars().count();
                if n < min { self.err(k, format!("Mínimo {min} caracteres")) } else if n > max { self.err(k, format!("Máximo {max} caracteres")) }
                t
            }
            None => { self.err(k, "Campo obligatorio"); String::new() }
            _ => { self.err(k, "Tipo de dato no válido"); String::new() }
        }
    }
    /// Optional / nullable trimmed string; empty becomes None like the web forms send.
    pub fn so(&mut self, k: &str, max: usize) -> Option<String> {
        match self.get(k) {
            Some(Value::String(s)) => {
                let t = s.trim().to_string();
                if t.chars().count() > max { self.err(k, format!("Máximo {max} caracteres")) }
                if t.is_empty() { None } else { Some(t) }
            }
            None => None,
            _ => { self.err(k, "Tipo de dato no válido"); None }
        }
    }
    pub fn raw_s(&mut self, k: &str, max: usize) -> String {
        match self.get(k) {
            Some(Value::String(s)) if s.chars().count() <= max => s.clone(),
            Some(Value::String(_)) => { self.err(k, format!("Máximo {max} caracteres")); String::new() }
            None => { self.err(k, "Campo obligatorio"); String::new() }
            _ => { self.err(k, "Tipo de dato no válido"); String::new() }
        }
    }
    pub fn email(&mut self, k: &str) -> String {
        let s = self.s(k, 1, 254).to_lowercase();
        if !s.is_empty() && !is_email(&s) { self.err(k, "Correo electrónico no válido") }
        s
    }
    pub fn int(&mut self, k: &str, min: i64, max: i64) -> i64 {
        match self.get(k) {
            Some(v) => match v.as_i64().filter(|_| v.is_i64() || v.is_u64()) {
                Some(n) if n < min => { self.err(k, format!("Debe ser al menos {min}")); n }
                Some(n) if n > max => { self.err(k, format!("Debe ser como máximo {max}")); n }
                Some(n) => n,
                None => { self.err(k, "Tipo de dato no válido"); 0 }
            },
            None => { self.err(k, "Campo obligatorio"); 0 }
        }
    }
    pub fn int_opt(&mut self, k: &str, min: i64, max: i64) -> Option<i64> {
        if self.get(k).is_none() { return None; }
        Some(self.int(k, min, max))
    }
    pub fn int_or(&mut self, k: &str, min: i64, max: i64, d: i64) -> i64 {
        if self.get(k).is_none() { d } else { self.int(k, min, max) }
    }
    pub fn boolean_or(&mut self, k: &str, d: bool) -> bool {
        match self.get(k) { Some(Value::Bool(b)) => *b, None => d, _ => { self.err(k, "Tipo de dato no válido"); d } }
    }
    pub fn bo(&mut self, k: &str) -> Option<bool> {
        match self.get(k) { Some(Value::Bool(b)) => Some(*b), None => None, _ => { self.err(k, "Tipo de dato no válido"); None } }
    }
    pub fn one_of(&mut self, k: &str, opts: &[&str]) -> String {
        let s = self.raw_s(k, 64);
        if !s.is_empty() && !opts.contains(&s.as_str()) { self.err(k, "Opción no válida") }
        s
    }
    pub fn one_of_opt(&mut self, k: &str, opts: &[&str]) -> Option<String> {
        if self.get(k).is_none() { return None; }
        Some(self.one_of(k, opts))
    }
    pub fn uuid(&mut self, k: &str) -> String {
        let s = self.raw_s(k, 64);
        if !s.is_empty() && !is_uuid(&s) { self.err(k, "Identificador no válido") }
        s
    }
    pub fn uuid_opt(&mut self, k: &str) -> Option<String> {
        if self.get(k).is_none() { return None; }
        Some(self.uuid(k))
    }
    pub fn date(&mut self, k: &str) -> String {
        let s = self.raw_s(k, 10);
        if !s.is_empty() && !is_date(&s) { self.err(k, "Formato AAAA-MM-DD") }
        s
    }
    pub fn date_opt(&mut self, k: &str) -> Option<String> {
        if self.get(k).is_none() { return None; }
        match self.get(k) { Some(Value::String(s)) if s.is_empty() => None, _ => Some(self.date(k)) }
    }
    pub fn datetime(&mut self, k: &str) -> String {
        let s = self.raw_s(k, 40);
        match parse_datetime(&s) { Some(d) => d, None => { if !s.is_empty() { self.err(k, "Fecha y hora no válidas") } String::new() } }
    }
    pub fn color(&mut self, k: &str, d: &str) -> String {
        if self.get(k).is_none() { return d.to_string(); }
        let s = self.raw_s(k, 7);
        let ok = s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
        if !ok { self.err(k, "Formato no válido") }
        s
    }
    pub fn custom(&mut self, k: &str, msg: &str) { self.err(k, msg) }

    pub fn finish(self) -> Result<(), ApiError> {
        if self.errs.is_empty() { return Ok(()); }
        let details: Vec<Value> = self.errs.into_iter().map(|(p, m)| json!({ "path": p, "message": m })).collect();
        Err(ApiError::new(400, "Datos no válidos").with_details(Value::Array(details)))
    }
}
