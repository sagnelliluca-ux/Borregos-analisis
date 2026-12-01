use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};
use serde_json::{json, Value};

/// API error with the same JSON shape and Spanish messages as the Node server.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub details: Option<Value>,
}

pub type ApiResult<T = Response> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self { status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), message: message.into(), details: None }
    }
    pub fn with_details(mut self, d: Value) -> Self { self.details = Some(d); self }
    pub fn not_found(what: &str) -> Self { Self::new(404, format!("{what}: no encontrado")) }
    pub fn unauthorized() -> Self { Self::new(401, "Sesión no iniciada") }
    pub fn forbidden(msg: &str) -> Self { Self::new(403, msg) }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.message });
        if let Some(d) = self.details { body["details"] = d; }
        (self.status, Json(body)).into_response()
    }
}

/// Map SQLite constraint failures to the same responses the Postgres server gives.
impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        if let rusqlite::Error::SqliteFailure(f, Some(msg)) = &e {
            use rusqlite::ffi::*;
            match f.extended_code {
                SQLITE_CONSTRAINT_UNIQUE | SQLITE_CONSTRAINT_PRIMARYKEY => return Self::new(409, unique_message(msg)),
                SQLITE_CONSTRAINT_FOREIGNKEY => return Self::new(409, "Este registro está en uso por otros datos"),
                SQLITE_CONSTRAINT_CHECK => return Self::new(400, "Valor fuera del rango permitido"),
                _ => {}
            }
        }
        crate::monitor::global().error("db", &format!("{e}"));
        Self::new(500, "Error interno del servidor")
    }
}

fn unique_message(msg: &str) -> String {
    let m = msg.to_ascii_lowercase();
    if m.contains("users.email") { "Ya existe una cuenta con este correo" }
    else if m.contains("team_roster.jersey_number") { "Ese número de camiseta ya está en uso en esta plantilla" }
    else if m.contains("team_roster.player_id") { "El jugador ya está en esta plantilla" }
    else if m.contains("team_roster.team_id, team_roster.season_id") { "Este equipo ya tiene capitán" }
    else if m.contains("seasons.") { "Ya existe una temporada con ese nombre" }
    else { "Valor duplicado" }
    .to_string()
}
