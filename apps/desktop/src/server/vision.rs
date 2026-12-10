//! Vision module (same contract as apps/api/src/lib/vision.ts + routes/vision.ts; see docs/VISION.md).
//!
//! The module is the Python service in vision/borregos_vision, embedded in the .exe and run from its own
//! environment under <data>\vision\runtime. «Instalar» builds that environment with uv (downloaded from PyPI,
//! SHA-256 pinned), with PyTorch from the CUDA index that matches the NVIDIA driver. The service starts on
//! 127.0.0.1 with a random token the first time it is needed and stops with the app.
use super::{error::{ApiError, ApiResult}, St, User};
use axum::{
    body::{Body, Bytes},
    extract::{Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{any, get, post},
    Json, Router,
};
use hyper_util::{client::legacy::{connect::HttpConnector, Client}, rt::TokioExecutor};
use include_dir::{include_dir, Dir};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, process::Stdio, sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, sync::Mutex};

static APP: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../vision/borregos_vision");
const REQUIREMENTS: &str = include_str!("../../../../vision/requirements.txt");
pub const TORCH: &str = "2.9.1";
pub const TORCHVISION: &str = "0.24.1";
pub const PYTHON_VERSION: &str = "3.12";
/// uv for Windows, from PyPI (the wheel contains uv.exe), pinned by hash.
const UV_WHEEL: &str = "https://files.pythonhosted.org/packages/57/60/a645cca710448004268b7731c4dc6fc7d084a7c620fc73ecc2127cb61661/uv-0.11.32-py3-none-win_amd64.whl";
const UV_WHEEL_SHA256: &str = "855632ee1d2a8491986efa54c562b806cd32477761889a1e13624b519d98a45e";
const UV_IN_WHEEL: &str = "uv-0.11.32.data/scripts/uv.exe";
#[cfg_attr(not(windows), allow(dead_code))]
const NO_WINDOW: u32 = 0x0800_0000;

/// PyTorch index for an NVIDIA driver version (None = no NVIDIA GPU). CUDA wheels for Windows are not on PyPI.
pub fn torch_index_for(driver: Option<&str>, gpu: Option<&str>, force: Option<&str>) -> Value {
    let cpu = |why: String| json!({ "variant": "cpu", "index": "https://download.pytorch.org/whl/cpu", "label": format!("CPU ({why})"), "driver": driver, "gpu": gpu });
    if force == Some("cpu") { return cpu("elegido a mano".into()); }
    let Some(d) = driver else { return cpu("no se encontró una GPU NVIDIA".into()) };
    let major: u32 = d.split('.').next().and_then(|x| x.parse().ok()).unwrap_or(0);
    let cu = if major >= 580 { "cu130" } else if major >= 570 { "cu128" } else if major >= 560 { "cu126" } else { "" };
    if cu.is_empty() { return cpu(format!("controlador {d} demasiado antiguo: actualízalo a 560 o más")); }
    json!({ "variant": "cuda", "index": format!("https://download.pytorch.org/whl/{cu}"),
            "label": format!("CUDA {}.{} ({}, controlador {d})", &cu[2..4], &cu[4..], gpu.unwrap_or("NVIDIA")), "driver": driver, "gpu": gpu })
}

/// The uv commands that build the environment, in order.
pub fn install_plan(uv: &str, venv: &Path, python: &Path, app: &Path, torch_index: &str, override_index: Option<&str>) -> Vec<(&'static str, String, Vec<String>)> {
    let p = |x: &Path| x.to_string_lossy().to_string();
    let mut torch = vec![uv.into(), "pip".into(), "install".into(), "--python".into(), p(python), format!("torch=={TORCH}"), format!("torchvision=={TORCHVISION}")];
    match override_index {
        Some("pypi") => {}
        Some(i) => { torch.push("--index-url".into()); torch.push(i.into()); }
        None => { torch.push("--index-url".into()); torch.push(torch_index.into()); }
    }
    vec![
        ("python", format!("Python {PYTHON_VERSION}"), vec![uv.into(), "venv".into(), "--python".into(), PYTHON_VERSION.into(), "--allow-existing".into(), p(venv)]),
        ("torch", format!("PyTorch {TORCH}"), torch),
        ("deps", "Ultralytics YOLO11, OpenCV y servidor".into(), vec![uv.into(), "pip".into(), "install".into(), "--python".into(), p(python), "-r".into(), p(&app.join("requirements.txt"))]),
        ("check", "Comprobación".into(), vec![p(python), "-c".into(), "import json,torch,ultralytics,cv2,fastapi;print(json.dumps({\"torch\":torch.__version__,\"cuda\":torch.cuda.is_available(),\"ultralytics\":ultralytics.__version__}))".into()]),
    ]
}

struct Inner {
    state: &'static str,
    error: Option<String>,
    steps: Vec<Value>,
    torch: Option<Value>,
    child: Option<tokio::process::Child>,
    port: u16,
}

pub struct Vision {
    root: PathBuf,
    runtime: PathBuf,
    /// Videoteca folder (<id>.bin): the service analyses those files and writes <id>.vision/ next to them.
    videos: PathBuf,
    token: String,
    inner: Mutex<Inner>,
    client: Client<HttpConnector, Body>,
}

impl Vision {
    pub fn new(data_dir: &Path) -> Arc<Self> {
        let root = data_dir.join("vision");
        let runtime = root.join("runtime");
        let _ = std::fs::create_dir_all(&runtime);
        let token = format!("{}{}", crate::db::new_id(), crate::db::new_id()).replace('-', "");
        let v = Vision {
            root, runtime, token, videos: data_dir.join("videos"),
            inner: Mutex::new(Inner { state: "not_installed", error: None, steps: vec![], torch: None, child: None, port: 0 }),
            client: Client::builder(TokioExecutor::new()).build_http(),
        };
        if v.python().is_some() { v.inner.try_lock().expect("new").state = "stopped"; }
        Arc::new(v)
    }

    fn venv(&self) -> PathBuf { self.runtime.join("venv") }
    fn venv_python(&self) -> PathBuf {
        if cfg!(windows) { self.venv().join("Scripts").join("python.exe") } else { self.venv().join("bin").join("python") }
    }
    fn app_dir(&self) -> PathBuf { std::env::var_os("VISION_APP_DIR").map(PathBuf::from).unwrap_or_else(|| self.runtime.join("app")) }
    fn log_file(&self) -> PathBuf { self.runtime.join("install.log") }
    fn external(&self) -> bool { std::env::var_os("VISION_PYTHON").is_some() }

    /// VISION_PYTHON points at an existing environment (development); otherwise the one built by «Instalar».
    fn python(&self) -> Option<PathBuf> {
        if let Some(p) = std::env::var_os("VISION_PYTHON") { let p = PathBuf::from(p); return p.exists().then_some(p); }
        let p = self.venv_python();
        (p.exists() && self.runtime.join("installed.json").exists()).then_some(p)
    }

    /// Writes the embedded service code (refreshed on every start, so updating the .exe updates the module).
    fn write_app(&self) -> std::io::Result<()> {
        if std::env::var_os("VISION_APP_DIR").is_some() { return Ok(()); }
        let dir = self.runtime.join("app");
        let pkg = dir.join("borregos_vision");
        let _ = std::fs::remove_dir_all(&pkg);
        fn walk(d: &Dir<'_>, out: &Path) -> std::io::Result<()> {
            for f in d.files() {
                if f.path().to_string_lossy().contains("__pycache__") { continue; }
                let target = out.join(f.path());
                if let Some(parent) = target.parent() { std::fs::create_dir_all(parent)?; }
                std::fs::write(target, f.contents())?;
            }
            for sub in d.dirs() { walk(sub, out)?; }
            Ok(())
        }
        std::fs::create_dir_all(&pkg)?;
        walk(&APP, &pkg)?;
        // Before the volleyball_analytics stack the module carried Tobio's code; it is no longer used.
        let _ = std::fs::remove_dir_all(dir.join("third_party").join("tobio"));
        std::fs::write(dir.join("requirements.txt"), REQUIREMENTS)
    }

    fn log_tail(&self, lines: usize) -> String {
        let t = std::fs::read_to_string(self.log_file()).unwrap_or_default().replace('\r', "\n");
        let all: Vec<&str> = t.lines().filter(|l| !l.trim().is_empty()).collect();
        all[all.len().saturating_sub(lines)..].join("\n")
    }

    pub async fn status(&self) -> Value {
        let mut g = self.inner.lock().await;
        if let Some(c) = g.child.as_mut() {
            if let Ok(Some(code)) = c.try_wait() {
                g.child = None;
                if g.state != "stopped" { g.state = "error"; g.error = Some(format!("El módulo de visión se cerró (código {code}).")); }
            }
        }
        let installed: Value = std::fs::read_to_string(self.runtime.join("installed.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        json!({
            "state": g.state, "error": g.error, "steps": g.steps, "torch": g.torch, "installed": installed,
            "available": g.state != "installing" && self.python().is_some(), "external": self.external(),
            "dataDir": self.root.to_string_lossy(), "port": if g.port == 0 { Value::Null } else { json!(g.port) }, "log": self.log_tail(40),
        })
    }

    pub async fn gpu(&self) -> (Option<String>, Option<String>) {
        let mut cmd = Command::new("nvidia-smi");
        cmd.args(["--query-gpu=name,driver_version", "--format=csv,noheader"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(NO_WINDOW);
        let Ok(out) = cmd.output().await else { return (None, None) };
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        let Some(line) = text.lines().find(|l| l.contains(',')) else { return (None, None) };
        let mut it = line.split(',').map(|s| s.trim().to_string());
        let gpu = it.next().filter(|s| !s.is_empty());
        let driver = it.next().filter(|s| !s.is_empty());
        (driver, gpu)
    }

    fn append_log(&self, s: &str) {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.log_file()) { let _ = f.write_all(s.as_bytes()); }
    }

    /// The uv the module was installed with, without downloading anything (for optional components installed by the
    /// service itself, e.g. transformers for «Estado de juego»).
    fn uv_known(&self) -> String {
        if let Some(u) = std::env::var_os("UV") { return u.to_string_lossy().into(); }
        let exe = self.runtime.join("tools").join("uv.exe");
        if cfg!(windows) && exe.exists() { exe.to_string_lossy().into() } else { "uv".into() }
    }

    /// uv: UV env var, the copy downloaded before, or (Windows) download it now; elsewhere `uv` on PATH.
    async fn uv(&self) -> Result<String, String> {
        if let Some(u) = std::env::var_os("UV") { return Ok(u.to_string_lossy().into()); }
        if !cfg!(windows) { return Ok("uv".into()); }
        let tools = self.runtime.join("tools");
        let exe = tools.join("uv.exe");
        if exe.exists() { return Ok(exe.to_string_lossy().into()); }
        std::fs::create_dir_all(&tools).map_err(|e| e.to_string())?;
        let whl = tools.join("uv.whl");
        self.append_log(&format!("\n$ curl.exe -L -o {} {UV_WHEEL}\n", whl.display()));
        run(&["curl.exe".into(), "-L".into(), "--fail".into(), "--silent".into(), "--show-error".into(), "-o".into(), whl.to_string_lossy().into(), UV_WHEEL.into()], &[], |s| self.append_log(s)).await
            .map_err(|_| "No se pudo descargar uv (revisa la conexión a internet).".to_string())?;
        let bytes = std::fs::read(&whl).map_err(|e| e.to_string())?;
        let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
        let hex: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if hex != UV_WHEEL_SHA256 {
            let _ = std::fs::remove_file(&whl);
            return Err("El archivo de uv descargado no coincide con el esperado (SHA-256); no se usó.".into());
        }
        // tar.exe (bsdtar, part of Windows 10/11) reads zip files.
        run(&["tar.exe".into(), "-xf".into(), whl.to_string_lossy().into(), "-C".into(), tools.to_string_lossy().into(), UV_IN_WHEEL.into()], &[], |s| self.append_log(s)).await
            .map_err(|_| "No se pudo descomprimir uv.".to_string())?;
        std::fs::rename(tools.join(UV_IN_WHEEL), &exe).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(tools.join("uv-0.11.32.data"));
        let _ = std::fs::remove_file(&whl);
        Ok(exe.to_string_lossy().into())
    }

    pub async fn install(self: &Arc<Self>, force: Option<String>) {
        {
            let g = self.inner.lock().await;
            if g.state == "installing" { return; }
        }
        self.stop().await;
        let (driver, gpu) = self.gpu().await;
        let torch = torch_index_for(driver.as_deref(), gpu.as_deref(), force.as_deref());
        let _ = std::fs::write(self.log_file(), format!("Instalación {} · {}\n", chrono::Utc::now().to_rfc3339(), torch["label"].as_str().unwrap_or("")));
        {
            let mut g = self.inner.lock().await;
            g.state = "installing";
            g.error = None;
            g.torch = Some(torch.clone());
            g.steps = ["uv", "python", "torch", "deps", "check"].iter().zip(["Herramienta de instalación (uv)", &format!("Python {PYTHON_VERSION}"), &format!("PyTorch {TORCH} · {}", torch["label"].as_str().unwrap_or("")), "Ultralytics YOLO11, OpenCV y servidor", "Comprobación"])
                .map(|(k, l)| json!({ "key": k, "label": l, "status": "pending" })).collect();
        }
        let me = self.clone();
        tokio::spawn(async move { me.run_install(torch).await });
    }

    async fn set_step(&self, i: usize, status: &str) {
        let mut g = self.inner.lock().await;
        if let Some(s) = g.steps.get_mut(i) { s["status"] = json!(status); }
    }

    async fn fail(&self, i: usize, msg: String) {
        self.set_step(i, "error").await;
        let mut g = self.inner.lock().await;
        g.state = "error";
        g.error = Some(msg);
    }

    async fn run_install(&self, torch: Value) {
        self.set_step(0, "running").await;
        let uv = match self.uv().await {
            Ok(u) => u,
            Err(e) => return self.fail(0, e).await,
        };
        self.set_step(0, "done").await;
        if let Err(e) = self.write_app() { return self.fail(1, format!("No se pudo escribir el código del módulo: {e}")).await; }
        let over = std::env::var("VISION_TORCH_INDEX").ok();
        let plan = install_plan(&uv, &self.venv(), &self.venv_python(), &self.app_dir(), torch["index"].as_str().unwrap_or(""), over.as_deref());
        // Everything (Python itself, uv's cache) stays inside the module's folder.
        let env = [("UV_PYTHON_INSTALL_DIR", self.runtime.join("python")), ("UV_CACHE_DIR", self.runtime.join("cache"))];
        for (i, (key, label, cmd)) in plan.iter().enumerate() {
            let idx = i + 1;
            self.set_step(idx, "running").await;
            self.append_log(&format!("\n$ {}\n", cmd.join(" ")));
            match run(cmd, &env, |s| self.append_log(s)).await {
                Ok(out) => {
                    self.set_step(idx, "done").await;
                    if *key == "check" {
                        let info: Value = out.lines().last().and_then(|l| serde_json::from_str(l).ok()).unwrap_or(json!({}));
                        let mut rec = info.as_object().cloned().unwrap_or_default();
                        rec.insert("at".into(), json!(chrono::Utc::now().to_rfc3339()));
                        rec.insert("variant".into(), torch["variant"].clone());
                        rec.insert("index".into(), torch["index"].clone());
                        let d = ring::digest::digest(&ring::digest::SHA256, REQUIREMENTS.as_bytes());
                        rec.insert("requirementsSha".into(), json!(d.as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>()));
                        let _ = std::fs::write(self.runtime.join("installed.json"), serde_json::to_string_pretty(&Value::Object(rec)).unwrap_or_default());
                    }
                }
                Err(_) => {
                    let msg = if *key == "python" && std::env::var_os("UV").is_none() && !cfg!(windows) { "No se encontró uv.".to_string() } else { format!("Falló el paso «{label}». Revisa el registro.") };
                    return self.fail(idx, msg).await;
                }
            }
        }
        let mut g = self.inner.lock().await;
        g.state = "stopped";
    }

    /// A newer .exe may need packages the installed environment lacks (e.g. `lap` for ByteTrack): install
    /// what changed, quickly, instead of asking for a full reinstall. Skipped for external environments.
    async fn sync_requirements(&self) {
        if self.external() { return; }
        let digest = ring::digest::digest(&ring::digest::SHA256, REQUIREMENTS.as_bytes());
        let hex: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        let path = self.runtime.join("installed.json");
        let mut rec: Value = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
        if rec["requirementsSha"].as_str() == Some(hex.as_str()) { return; }
        let Ok(uv) = self.uv().await else { return };
        self.append_log(&format!("\nActualizando dependencias del módulo {}\n", chrono::Utc::now().to_rfc3339()));
        let cmd = vec![uv, "pip".into(), "install".into(), "--python".into(), self.venv_python().to_string_lossy().to_string(), "-r".into(), self.app_dir().join("requirements.txt").to_string_lossy().to_string()];
        let env = [("UV_PYTHON_INSTALL_DIR", self.runtime.join("python")), ("UV_CACHE_DIR", self.runtime.join("cache"))];
        match run(&cmd, &env, |s| self.append_log(s)).await {
            Ok(_) => {
                rec["requirementsSha"] = json!(hex);
                let _ = std::fs::write(&path, serde_json::to_string_pretty(&rec).unwrap_or_default());
                crate::monitor::global().info("vision", "Dependencias del módulo de visión actualizadas");
            }
            Err(e) => crate::monitor::global().warn("vision", &format!("No se pudieron actualizar las dependencias del módulo: {e}")),
        }
    }

    /// Starts the service if needed; returns its port once it answers /health.
    /// The service's port when it is running (never starts it).
    pub async fn running_port(&self) -> Option<u16> {
        let mut g = self.inner.lock().await;
        let port = g.port;
        let state = g.state;
        let alive = g.child.as_mut().map_or(false, |c| matches!(c.try_wait(), Ok(None)));
        if alive && state == "running" { Some(port) } else { None }
    }

    /// A JSON call to the service, which must be running. Err: a message for the person.
    pub async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let port = self.running_port().await.ok_or_else(|| "El módulo de visión no está en marcha".to_string())?;
        let b = hyper::Request::builder().method(method).uri(format!("http://127.0.0.1:{port}{path}")).header("x-vision-token", &self.token);
        let req = match body {
            Some(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())),
            None => b.body(Body::empty()),
        }.map_err(|e| e.to_string())?;
        let r = tokio::time::timeout(Duration::from_secs(10), self.client.request(req)).await
            .map_err(|_| "El módulo de visión no responde".to_string())?.map_err(|_| "El módulo de visión no responde".to_string())?;
        let status = r.status();
        let bytes = axum::body::to_bytes(Body::new(r.into_body()), 64 << 20).await.map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(v["error"]["message"].as_str().map(String::from).unwrap_or_else(|| format!("El módulo de visión respondió {}", status.as_u16())));
        }
        Ok(v)
    }

    pub async fn ensure(&self) -> ApiResult<u16> {
        let mut g = self.inner.lock().await;
        if let Some(c) = g.child.as_mut() {
            if matches!(c.try_wait(), Ok(None)) && g.state == "running" { return Ok(g.port); }
            g.child = None;
        }
        let Some(py) = self.python() else {
            return Err(ApiError::new(409, "El módulo de visión no está instalado. Instálalo en Visión → Modelos → Módulo."));
        };
        if g.state == "installing" { return Err(ApiError::new(409, "El módulo de visión se está instalando.")); }
        let _ = self.write_app();
        self.sync_requirements().await;
        let port = std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map(|a| a.port()).map_err(|_| ApiError::new(503, "No hay un puerto libre"))?;
        let mut cmd = Command::new(&py);
        let pythonpath = match std::env::var_os("PYTHONPATH") {
            Some(old) => std::env::join_paths([self.app_dir().into_os_string(), old]).unwrap_or_default(),
            None => self.app_dir().into_os_string(),
        };
        cmd.args(["-m", "borregos_vision", "--data-dir"]).arg(&self.root).args(["--port", &port.to_string()]).arg("--videos-dir").arg(&self.videos)
            .current_dir(&self.root).env("VISION_TOKEN", &self.token).env("VISION_UV", self.uv_known()).env("PYTHONPATH", pythonpath).env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        // «Visión en vivo» reads the recordings with the app's FFmpeg (the copy inside the .exe).
        if let Some((ff, _)) = super::media::ffmpeg(self.root.parent().unwrap_or(&self.root)).await { cmd.env("FFMPEG_PATH", ff); }
        #[cfg(windows)]
        cmd.creation_flags(NO_WINDOW);
        let mut child = cmd.spawn().map_err(|e| ApiError::new(503, &format!("No se pudo arrancar el módulo de visión: {e}")))?;
        let mut stderr = child.stderr.take();
        g.state = "starting";
        g.port = port;
        g.error = None;
        let t0 = std::time::Instant::now();
        while t0.elapsed() < Duration::from_secs(90) {
            if let Ok(Some(code)) = child.try_wait() {
                let mut tail = String::new();
                if let Some(e) = stderr.as_mut() { let _ = e.read_to_string(&mut tail).await; }
                let last: Vec<&str> = tail.lines().rev().take(3).collect();
                g.state = "error";
                g.error = Some(format!("El módulo de visión se cerró al arrancar (código {code}). {}", last.into_iter().rev().collect::<Vec<_>>().join(" ")));
                crate::monitor::global().error("vision", g.error.as_deref().unwrap_or(""));
                return Err(ApiError::new(503, g.error.as_deref().unwrap_or("")));
            }
            let req = hyper::Request::get(format!("http://127.0.0.1:{port}/health")).body(Body::empty()).expect("req");
            if let Ok(r) = self.client.request(req).await {
                if r.status().is_success() {
                    // Keep draining stderr so the pipe never fills up.
                    if let Some(mut e) = stderr { tokio::spawn(async move { let mut sink = Vec::new(); let _ = e.read_to_end(&mut sink).await; }); }
                    g.child = Some(child);
                    g.state = "running";
                    crate::monitor::global().info("vision", &format!("Módulo de visión en 127.0.0.1:{port}"));
                    return Ok(port);
                }
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let _ = child.kill().await;
        g.state = "error";
        g.error = Some("El módulo de visión tardó demasiado en arrancar.".into());
        Err(ApiError::new(503, "El módulo de visión tardó demasiado en arrancar."))
    }

    /// Stops the service and everything it started (a training process included).
    pub async fn stop(&self) {
        let mut g = self.inner.lock().await;
        if g.state != "installing" { g.state = if self.python().is_some() { "stopped" } else { "not_installed" }; }
        let Some(mut child) = g.child.take() else { return };
        if let Some(pid) = child.id() {
            #[cfg(windows)]
            {
                let mut k = Command::new("taskkill");
                k.args(["/T", "/F", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(NO_WINDOW);
                let _ = k.status().await;
            }
            #[cfg(not(windows))]
            {
                // SIGTERM: the service stops its training process itself before exiting.
                let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status().await;
                if tokio::time::timeout(Duration::from_secs(8), child.wait()).await.is_ok() { return; }
            }
        }
        let _ = child.kill().await;
    }
}

async fn run(cmd: &[String], env: &[(&str, PathBuf)], on: impl Fn(&str)) -> Result<String, String> {
    let mut c = Command::new(&cmd[0]);
    c.args(&cmd[1..]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    for (k, v) in env { c.env(k, v); }
    #[cfg(windows)]
    c.creation_flags(NO_WINDOW);
    let mut child = c.spawn().map_err(|e| { on(&format!("{e}\n")); e.to_string() })?;
    let (mut so, mut se) = (child.stdout.take().expect("stdout"), child.stderr.take().expect("stderr"));
    let mut out = String::new();
    let (mut b1, mut b2) = ([0u8; 8192], [0u8; 8192]);
    let (mut done1, mut done2) = (false, false);
    while !(done1 && done2) {
        tokio::select! {
            r = so.read(&mut b1), if !done1 => match r { Ok(0) | Err(_) => done1 = true, Ok(n) => { let s = String::from_utf8_lossy(&b1[..n]); on(&s); out.push_str(&s); } },
            r = se.read(&mut b2), if !done2 => match r { Ok(0) | Err(_) => done2 = true, Ok(n) => on(&String::from_utf8_lossy(&b2[..n])) },
        }
    }
    let st = child.wait().await.map_err(|e| e.to_string())?;
    if st.success() { Ok(out) } else { Err(format!("exit {st}")) }
}

// ───────────── Routes ─────────────
pub fn routes() -> Router<St> {
    Router::new()
        .route("/module", get(module))
        .route("/module/gpu", get(module_gpu))
        .route("/module/log", get(module_log))
        .route("/module/install", post(module_install))
        .route("/module/start", post(module_start))
        .route("/module/stop", post(module_stop))
        .route("/{*rest}", any(forward))
}

/// Writes need an editor and the `x-vision: 1` header (a cross-site form cannot set it; uploads are multipart).
fn guard(user: &User, method: &Method, headers: &HeaderMap) -> ApiResult<()> {
    if method == Method::GET || method == Method::HEAD { return Ok(()); }
    user.require_editor()?;
    if headers.get("x-vision").and_then(|v| v.to_str().ok()) != Some("1") { return Err(ApiError::new(400, "Falta la cabecera x-vision")); }
    Ok(())
}

async fn module(State(s): State<St>, _u: User) -> Json<Value> { Json(s.vision.status().await) }

async fn module_gpu(State(s): State<St>, _u: User) -> Json<Value> {
    let (driver, gpu) = s.vision.gpu().await;
    Json(json!({ "driver": driver, "gpu": gpu, "torch": torch_index_for(driver.as_deref(), gpu.as_deref(), None) }))
}

async fn module_log(State(s): State<St>, _u: User) -> Response {
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], s.vision.log_tail(400)).into_response()
}

async fn module_install(State(s): State<St>, u: User, headers: HeaderMap, b: Bytes) -> ApiResult<Json<Value>> {
    guard(&u, &Method::POST, &headers)?;
    let v = super::body(&b)?;
    let force = v["variant"].as_str().filter(|x| *x == "cpu" || *x == "cuda").map(String::from);
    s.vision.install(force).await;
    Ok(Json(s.vision.status().await))
}

async fn module_start(State(s): State<St>, u: User, headers: HeaderMap) -> ApiResult<Json<Value>> {
    guard(&u, &Method::POST, &headers)?;
    s.vision.ensure().await?;
    Ok(Json(s.vision.status().await))
}

async fn module_stop(State(s): State<St>, u: User, headers: HeaderMap) -> ApiResult<Json<Value>> {
    guard(&u, &Method::POST, &headers)?;
    s.vision.stop().await;
    Ok(Json(s.vision.status().await))
}

/// Which of these Videoteca ids belong to the user's organisation.
fn own_ids(s: &St, org: &str, ids: &[String]) -> std::collections::HashSet<String> {
    let c = crate::db::lock(&s.db);
    ids.iter().filter(|i| !i.is_empty() && i.len() <= 64 && i.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-'))
        .filter(|i| c.query_row("SELECT 1 FROM videos WHERE id=?1 AND org_id=?2", [i.as_str(), org], |_| Ok(())).is_ok())
        .cloned().collect()
}

async fn forward(State(s): State<St>, u: User, req: Request) -> ApiResult<Response> {
    guard(&u, req.method(), req.headers())?;
    let pq = req.uri().path_and_query().map(|x| x.as_str()).unwrap_or("/").to_string();
    let mut sub = pq.strip_prefix("/api/vision").unwrap_or(&pq).to_string();
    let (path, query) = sub.split_once('?').map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or((sub.clone(), String::new()));
    // Videoteca videos: only the organisation's own.
    if path == "/library/analyses" || path == "/library/examples" {
        let ids: Vec<String> = query.split('&').find_map(|kv| kv.strip_prefix("ids=")).unwrap_or("").split(',').map(String::from).collect();
        let own = own_ids(&s, &u.org_id, &ids);
        sub = format!("{path}?ids={}", ids.into_iter().filter(|i| own.contains(i)).collect::<Vec<_>>().join(","));
    } else if let Some(rest) = path.strip_prefix("/library/") {
        let id = rest.split('/').next().unwrap_or("").to_string();
        if own_ids(&s, &u.org_id, &[id.clone()]).is_empty() { return Err(ApiError::new(404, "Video no encontrado")); }
    } else if (path == "/bench" || path == "/cameras") && req.method() == Method::POST {
        let (_, body) = req.into_parts();
        let bytes = axum::body::to_bytes(body, 1 << 20).await.map_err(|_| ApiError::new(400, "Datos no válidos"))?;
        let v = super::body(&bytes)?;
        if let Some(id) = v["videoId"].as_str() {
            if own_ids(&s, &u.org_id, &[id.to_string()]).is_empty() { return Err(ApiError::new(404, "Video no encontrado")); }
        }
        let port = s.vision.ensure().await?;
        let out = hyper::Request::post(format!("http://127.0.0.1:{port}{sub}")).header(header::CONTENT_TYPE, "application/json")
            .header("x-vision-token", &s.vision.token).body(Body::from(v.to_string())).expect("req");
        let r = s.vision.client.request(out).await.map_err(|_| ApiError::new(503, "El módulo de visión no responde"))?;
        return Ok(relay(r));
    }
    let port = s.vision.ensure().await?;
    let mut b = hyper::Request::builder().method(req.method().clone()).uri(format!("http://127.0.0.1:{port}{sub}")).header("x-vision-token", &s.vision.token);
    for h in [header::CONTENT_TYPE, header::CONTENT_LENGTH] {
        if let Some(v) = req.headers().get(&h) { b = b.header(h, v.clone()); }
    }
    let out = b.body(req.into_body()).map_err(|_| ApiError::new(400, "Solicitud no válida"))?;
    let r = s.vision.client.request(out).await
        .map_err(|_| ApiError::new(503, "El módulo de visión no responde. Reinícialo en Visión → Modelos → Módulo."))?;
    Ok(relay(r))
}

fn relay(r: hyper::Response<hyper::body::Incoming>) -> Response {
    let status = StatusCode::from_u16(r.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut res = Response::builder().status(status);
    for h in [header::CONTENT_TYPE, header::CONTENT_LENGTH, header::CACHE_CONTROL, header::CONTENT_DISPOSITION] {
        if let Some(v) = r.headers().get(&h) { res = res.header(h, v.clone()); }
    }
    res.body(Body::new(r.into_body())).unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn torch_index_follows_the_driver() {
        assert_eq!(torch_index_for(Some("581.57"), Some("RTX 4060"), None)["index"], "https://download.pytorch.org/whl/cu130");
        assert_eq!(torch_index_for(Some("572.16"), None, None)["index"], "https://download.pytorch.org/whl/cu128");
        assert_eq!(torch_index_for(Some("566.03"), None, None)["index"], "https://download.pytorch.org/whl/cu126");
        assert_eq!(torch_index_for(Some("531.79"), None, None)["variant"], "cpu");
        assert_eq!(torch_index_for(None, None, None)["variant"], "cpu");
        assert_eq!(torch_index_for(Some("581.57"), None, Some("cpu"))["variant"], "cpu");
    }

    #[test]
    fn plan_installs_torch_first_from_the_cuda_index() {
        let plan = install_plan("uv", Path::new("/v"), Path::new("/v/bin/python"), Path::new("/app"), "https://download.pytorch.org/whl/cu130", None);
        assert_eq!(plan.iter().map(|p| p.0).collect::<Vec<_>>(), ["python", "torch", "deps", "check"]);
        assert_eq!(plan[1].2[5..], ["torch==2.9.1", "torchvision==0.24.1", "--index-url", "https://download.pytorch.org/whl/cu130"]);
    }

    #[test]
    fn embedded_service_code_is_complete() {
        for f in ["__init__.py", "__main__.py", "app.py", "jobs.py", "stack.py", "store.py", "gpu.py", "errors.py"] {
            assert!(APP.get_file(f).is_some(), "{f} missing from the embedded module");
        }
        assert!(REQUIREMENTS.contains("ultralytics==") && REQUIREMENTS.contains("lap"));
        for f in ["pipeline/runtime.py", "pipeline/analyze.py", "pipeline/ball.py", "pipeline/players.py", "pipeline/calibration.py", "pipeline/results.py", "pipeline/bench.py", "library_api.py",
                  "live.py", "actions/__init__.py", "actions/api.py", "actions/job.py", "actions/engines.py", "actions/examples.py",
                  "actions/contacts.py", "actions/detector.py", "actions/chain.py", "actions/validation.py",
                  "remote_zip.py", "components.py", "gamestate/__init__.py", "gamestate/preprocess.py", "gamestate/segments.py",
                  "actions/acceptance.py", "actions/calibration.py", "players/__init__.py", "players/numbers.py", "players/identities.py", "players/api.py",
                  "livevision/__init__.py", "livevision/reader.py", "livevision/session.py", "livevision/api.py"] {
            assert!(APP.get_file(f).is_some(), "{f} missing from the embedded module");
        }
        // The code of the models before the stack is gone (they live, untouched, in the backup of the data folder).
        for f in ["train.py", "frames.py", "dataset.py", "roboflow.py", "models.py", "prelabel.py", "actions/pose.py", "actions/split.py"] {
            assert!(APP.get_file(f).is_none(), "{f} should not be embedded any more");
        }
    }
}
