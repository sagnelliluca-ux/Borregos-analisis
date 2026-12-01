use super::{body, created, error::{ApiError, ApiResult}, validate::V, St, User, SESSION_COOKIE, SESSION_DAYS};
use crate::db::{self, new_id, now};
use axum::{body::Bytes, extract::State, http::header, response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::OnceLock;

#[derive(Serialize, Deserialize)]
struct SessionClaims { sub: String, exp: i64 }

#[derive(Serialize, Deserialize)]
pub struct DeviceClaims { pub typ: String, pub mid: String, pub did: String, pub org: String, pub exp: i64 }

pub fn sign_session(secret: &[u8], user_id: &str) -> String {
    let exp = chrono::Utc::now().timestamp() + SESSION_DAYS * 86400;
    encode(&Header::default(), &SessionClaims { sub: user_id.into(), exp }, &EncodingKey::from_secret(secret)).expect("jwt")
}
pub fn verify_session(secret: &[u8], token: &str) -> Option<String> {
    decode::<SessionClaims>(token, &DecodingKey::from_secret(secret), &Validation::default()).ok().map(|d| d.claims.sub)
}
pub fn sign_device(secret: &[u8], c: &DeviceClaims) -> String {
    encode(&Header::default(), c, &EncodingKey::from_secret(secret)).expect("jwt")
}
pub fn verify_device(secret: &[u8], token: &str) -> Option<DeviceClaims> {
    decode::<DeviceClaims>(token, &DecodingKey::from_secret(secret), &Validation::default()).ok().map(|d| d.claims)
}

fn session_cookie(token: &str) -> String {
    format!("{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}", SESSION_DAYS * 86400)
}

/// A real hash of a random string so unknown-email logins take as long as wrong passwords.
fn dummy_hash() -> &'static str {
    static H: OnceLock<String> = OnceLock::new();
    H.get_or_init(|| bcrypt::hash(format!("timing-equaliser-{}", new_id()), 10).expect("bcrypt"))
}

pub fn routes() -> Router<St> {
    Router::new()
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me))
}

async fn register(State(s): State<St>, b: Bytes) -> ApiResult<Response> {
    let b = body(&b)?;
    let mut v = V::new(&b);
    let org_name = v.s("organizationName", 2, 120);
    let display = v.s("displayName", 1, 120);
    let email = v.email("email");
    let password = v.raw_s("password", 200);
    if !password.is_empty() && password.chars().count() < 10 { v.custom("password", "La contraseña debe tener al menos 10 caracteres") }
    v.finish()?;
    let hash = tokio::task::spawn_blocking(move || bcrypt::hash(password, 12)).await.map_err(|_| ApiError::new(500, "Error interno del servidor"))?
        .map_err(|_| ApiError::new(500, "Error interno del servidor"))?;
    let (org_id, user_id, ts) = (new_id(), new_id(), now());
    {
        let mut c = db::lock(&s.db);
        let tx = c.transaction()?;
        tx.execute("INSERT INTO organizations(id, name, created_at) VALUES (?1,?2,?3)", (&org_id, &org_name, &ts))?;
        tx.execute("INSERT INTO users(id, org_id, email, password_hash, display_name, role, created_at) VALUES (?1,?2,?3,?4,?5,'admin',?6)",
            (&user_id, &org_id, &email, &hash, &display, &ts))?;
        tx.commit()?;
    }
    crate::monitor::global().info("auth", &format!("Nuevo espacio «{org_name}» creado por {email}"));
    let user = json!({ "id": user_id, "orgId": org_id, "email": email, "displayName": display, "role": "admin", "organizationName": org_name });
    let mut res = created(json!({ "user": user }));
    res.headers_mut().insert(header::SET_COOKIE, session_cookie(&sign_session(&s.jwt_secret, &user_id)).parse().unwrap());
    Ok(res)
}

async fn login(State(s): State<St>, b: Bytes) -> ApiResult<Response> {
    let b = body(&b)?;
    let mut v = V::new(&b);
    let email = v.email("email");
    let password = v.s("password", 1, 200);
    v.finish()?;
    let row = {
        let c = db::lock(&s.db);
        db::one(&c, "SELECT u.id, u.org_id, u.email, u.display_name, u.role, u.password_hash, o.name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.email = ?1",
            [&email], &[("id", db::S), ("orgId", db::S), ("email", db::S), ("displayName", db::S), ("role", db::S), ("hash", db::S), ("organizationName", db::S)])?
    };
    let hash = row.as_ref().and_then(|r| r["hash"].as_str()).unwrap_or(dummy_hash()).to_string();
    let pw = password.clone();
    let ok = tokio::task::spawn_blocking(move || bcrypt::verify(pw, &hash).unwrap_or(false)).await.unwrap_or(false);
    let Some(mut user) = row.filter(|_| ok) else {
        crate::monitor::global().warn("auth", &format!("Inicio de sesión fallido para {email}"));
        return Err(ApiError::new(401, "Correo o contraseña incorrectos"));
    };
    user.as_object_mut().unwrap().remove("hash");
    let id = user["id"].as_str().unwrap().to_string();
    db::lock(&s.db).execute("UPDATE users SET last_login_at = ?1 WHERE id = ?2", (now(), &id))?;
    crate::monitor::global().info("auth", &format!("Sesión iniciada: {email}"));
    let mut res = Json(json!({ "user": user })).into_response();
    res.headers_mut().insert(header::SET_COOKIE, session_cookie(&sign_session(&s.jwt_secret, &id)).parse().unwrap());
    Ok(res)
}

async fn logout() -> Response {
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut().insert(header::SET_COOKIE, format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0").parse().unwrap());
    res
}

async fn me(State(s): State<St>, u: User) -> ApiResult<Json<serde_json::Value>> {
    let name: String = db::lock(&s.db).query_row("SELECT name FROM organizations WHERE id = ?1", [&u.org_id], |r| r.get(0))?;
    let mut j = u.json();
    j["organizationName"] = json!(name);
    Ok(Json(json!({ "user": j })))
}
