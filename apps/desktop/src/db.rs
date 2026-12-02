//! SQLite storage: one connection guarded by a mutex (all statements are sub-millisecond for this
//! workload), WAL journaling so readers never block, foreign keys enforced.
use rusqlite::{types::Value as SqlValue, Connection, OpenFlags, Row};
use serde_json::{Map, Value};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

pub type Db = Arc<Mutex<Connection>>;

/// Ordered migrations; PRAGMA user_version records how many have been applied.
const MIGRATIONS: &[&str] = &[include_str!("../assets/schema.sql"), include_str!("../assets/schema_v2.sql"), include_str!("../assets/schema_v3.sql")];

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -8000;",
    )?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(v.max(0) as usize) {
        conn.execute_batch("BEGIN")?;
        conn.execute_batch(sql)?;
        conn.execute_batch(&format!("PRAGMA user_version = {}; COMMIT;", i + 1))?;
    }
    Ok(())
}

pub fn lock(db: &Db) -> MutexGuard<'_, Connection> {
    // A panic while holding the lock must not take the whole app down: recover the guard.
    db.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// How a column is rendered in JSON (SQLite has no booleans or JSON types).
#[derive(Clone, Copy)]
pub enum K {
    S, // text or null
    I, // integer or null
    B, // 0/1 -> bool
    J, // JSON text -> value
}
pub use K::*;

pub fn row_to_json(row: &Row, spec: &[(&str, K)]) -> rusqlite::Result<Value> {
    let mut m = Map::with_capacity(spec.len());
    for (i, (name, kind)) in spec.iter().enumerate() {
        let raw: SqlValue = row.get(i)?;
        let v = match (kind, raw) {
            (_, SqlValue::Null) => Value::Null,
            (B, SqlValue::Integer(n)) => Value::Bool(n != 0),
            (I, SqlValue::Integer(n)) => Value::from(n),
            (I, SqlValue::Real(f)) => Value::from(f as i64),
            (J, SqlValue::Text(t)) => serde_json::from_str(&t).unwrap_or(Value::Null),
            (_, SqlValue::Text(t)) => Value::String(t),
            (_, SqlValue::Integer(n)) => Value::from(n),
            (_, SqlValue::Real(f)) => Value::from(f),
            (_, SqlValue::Blob(_)) => Value::Null,
        };
        m.insert((*name).to_string(), v);
    }
    Ok(Value::Object(m))
}

pub fn all(conn: &Connection, sql: &str, params: impl rusqlite::Params, spec: &[(&str, K)]) -> rusqlite::Result<Vec<Value>> {
    let mut st = conn.prepare_cached(sql)?;
    let rows = st.query_map(params, |r| row_to_json(r, spec))?;
    rows.collect()
}

pub fn one(conn: &Connection, sql: &str, params: impl rusqlite::Params, spec: &[(&str, K)]) -> rusqlite::Result<Option<Value>> {
    Ok(all(conn, sql, params, spec)?.into_iter().next())
}

pub fn exists(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> rusqlite::Result<bool> {
    let mut st = conn.prepare_cached(sql)?;
    st.exists(params)
}

pub fn count(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> rusqlite::Result<i64> {
    conn.query_row(sql, params, |r| r.get(0))
}
