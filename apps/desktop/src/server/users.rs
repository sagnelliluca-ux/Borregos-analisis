use super::{body, created, error::{ApiError, ApiResult}, validate::{V, ROLES}, St, User};
use crate::db::{self, new_id, now, S};
use axum::{body::Bytes, extract::{Path, State}, response::Response, routing::{get, patch}, Json, Router};
use serde_json::{json, Value};

const COLS: &str = "id, email, display_name, role, created_at, last_login_at";
const SPEC: &[(&str, db::K)] = &[("id", S), ("email", S), ("displayName", S), ("role", S), ("createdAt", S), ("lastLoginAt", S)];

pub fn routes() -> Router<St> {
    Router::new().route("/", get(list).post(create)).route("/{id}", patch(update).delete(remove))
}

async fn list(State(s): State<St>, u: User) -> ApiResult<Json<Value>> {
    let c = db::lock(&s.db);
    let users = db::all(&c, &format!("SELECT {COLS} FROM users WHERE org_id = ?1 ORDER BY display_name"), [&u.org_id], SPEC)?;
    Ok(Json(json!({ "users": users })))
}

async fn create(State(s): State<St>, u: User, b: Bytes) -> ApiResult<Response> {
    u.require_admin()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let email = v.email("email");
    let display = v.s("displayName", 1, 120);
    let role = v.one_of("role", ROLES);
    let password = v.raw_s("password", 200);
    if !password.is_empty() && password.chars().count() < 10 { v.custom("password", "La contraseña debe tener al menos 10 caracteres") }
    v.finish()?;
    let hash = tokio::task::spawn_blocking(move || bcrypt::hash(password, 12)).await.map_err(|_| ApiError::new(500, "Error interno del servidor"))?
        .map_err(|_| ApiError::new(500, "Error interno del servidor"))?;
    let id = new_id();
    let c = db::lock(&s.db);
    c.execute("INSERT INTO users(id, org_id, email, password_hash, display_name, role, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        (&id, &u.org_id, &email, &hash, &display, &role, now()))?;
    let user = db::one(&c, &format!("SELECT {COLS} FROM users WHERE id = ?1"), [&id], SPEC)?;
    crate::monitor::global().info("users", &format!("Miembro añadido: {email} ({role})"));
    Ok(created(json!({ "user": user })))
}

async fn update(State(s): State<St>, u: User, Path(id): Path<String>, b: Bytes) -> ApiResult<Json<Value>> {
    u.require_admin()?;
    let b = body(&b)?;
    let mut v = V::new(&b);
    let role = v.one_of_opt("role", ROLES);
    let display = if v.has("displayName") { Some(v.s("displayName", 1, 120)) } else { None };
    v.finish()?;
    if id == u.id && role.as_deref().map_or(false, |r| r != "admin") {
        return Err(ApiError::new(400, "No puedes quitarte tu propio rol de administrador"));
    }
    let c = db::lock(&s.db);
    let n = c.execute("UPDATE users SET role = COALESCE(?3, role), display_name = COALESCE(?4, display_name) WHERE id = ?1 AND org_id = ?2",
        (&id, &u.org_id, &role, &display))?;
    if n == 0 { return Err(ApiError::not_found("Usuario")); }
    Ok(Json(json!({ "user": db::one(&c, &format!("SELECT {COLS} FROM users WHERE id = ?1"), [&id], SPEC)? })))
}

async fn remove(State(s): State<St>, u: User, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    u.require_admin()?;
    if id == u.id { return Err(ApiError::new(400, "No puedes eliminar tu propia cuenta")); }
    let n = db::lock(&s.db).execute("DELETE FROM users WHERE id = ?1 AND org_id = ?2", (&id, &u.org_id))?;
    if n == 0 { return Err(ApiError::not_found("Usuario")); }
    Ok(Json(json!({ "ok": true })))
}
