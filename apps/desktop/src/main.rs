//! Borregos Performance — single-file Windows application.
//!
//! One executable contains the native window (Tauri 2 / WebView2), the web interface, the local
//! HTTP + WebSocket server phones and iPads connect to over the LAN, and the SQLite database engine.
//! Data lives in %LOCALAPPDATA%\BorregosPerformance, never inside the executable.
#![cfg_attr(all(windows, feature = "gui"), windows_subsystem = "windows")]

mod db;
mod monitor;
mod server;
mod tls;

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{atomic::AtomicU16, Arc, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;

const PREFERRED_PORT: u16 = 4317;
/// HTTPS port for phone cameras (secure page required by the browsers).
const PREFERRED_HTTPS_PORT: u16 = 4318;

struct Args { headless: bool, port: Option<u16>, https_port: Option<u16>, data_dir: Option<PathBuf>, open: Option<String> }

fn parse_args() -> Args {
    let mut a = Args { headless: !cfg!(feature = "gui"), port: None, https_port: None, data_dir: None, open: None };
    let mut it = std::env::args().skip(1);
    while let Some(x) = it.next() {
        match x.as_str() {
            "--headless" => a.headless = true,
            "--port" => a.port = it.next().and_then(|p| p.parse().ok()),
            "--https-port" => a.https_port = it.next().and_then(|p| p.parse().ok()),
            "--data-dir" => a.data_dir = it.next().map(PathBuf::from),
            // Open the window on a given in-app page, e.g. `--open /matches`.
            "--open" => a.open = it.next().filter(|p| p.starts_with('/')),
            _ => {}
        }
    }
    a
}

fn data_dir(args: &Args) -> PathBuf {
    args.data_dir.clone()
        .or_else(|| std::env::var_os("BP_DATA_DIR").map(PathBuf::from))
        .unwrap_or_else(|| dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("BorregosPerformance"))
}

/// Persistent signing key for sessions, created on first run (sessions survive restarts).
fn load_or_create_secret(dir: &std::path::Path) -> std::io::Result<Vec<u8>> {
    let path = dir.join("session.key");
    if let Ok(s) = std::fs::read_to_string(&path) {
        let s = s.trim();
        if s.len() >= 64 { return Ok(s.as_bytes().to_vec()); }
    }
    use rand::Rng;
    let key: String = (0..48).map(|_| format!("{:02x}", rand::rng().random::<u8>())).collect();
    std::fs::write(&path, &key)?;
    Ok(key.into_bytes())
}

pub fn fatal(title: &str, message: &str) -> ! {
    monitor::global().error("app", message);
    show_message(title, message);
    std::process::exit(1);
}

#[cfg(windows)]
fn show_message(title: &str, message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let w = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (t, m) = (w(title), w(message));
    unsafe { MessageBoxW(std::ptr::null_mut(), m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONERROR) };
}
#[cfg(not(windows))]
fn show_message(title: &str, message: &str) { eprintln!("{title}: {message}"); }

/// One copy per data folder: an exclusive OS lock held for the whole process lifetime.
/// The lock is released by the OS even if the app is killed, so a crash never blocks the next start.
fn acquire_instance_lock(dir: &std::path::Path) -> Option<std::fs::File> {
    let _ = std::fs::create_dir_all(dir);
    let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("app.lock")).ok()?;
    match f.try_lock() { Ok(()) => Some(f), Err(_) => None }
}

struct Running {
    state: server::St,
    shutdown: Mutex<Option<oneshot::Sender<()>>>,
    server_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    https: Option<axum_server::Handle>,
}

impl Running {
    /// Orderly stop: disconnect devices, stop accepting requests, flush the WAL into the database file.
    fn stop(&self, rt: &tokio::runtime::Runtime) {
        let mon = monitor::global();
        mon.info("app", "Cerrando Borregos Performance");
        self.state.hub.close_all();
        // The vision service (and a training it may be running) stops with the app.
        rt.block_on(async { let _ = tokio::time::timeout(Duration::from_secs(10), self.state.vision.stop()).await; });
        if let Some(tx) = self.shutdown.lock().unwrap().take() { let _ = tx.send(()); }
        if let Some(h) = &self.https { h.graceful_shutdown(Some(Duration::from_secs(1))); }
        if let Some(task) = self.server_task.lock().unwrap().take() {
            let _ = rt.block_on(async { tokio::time::timeout(Duration::from_secs(3), task).await });
        }
        let c = db::lock(&self.state.db);
        let _ = c.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
        mon.info("app", "Cierre completado");
    }
}

fn start(args: &Args, rt: &tokio::runtime::Runtime, gui: bool) -> (Arc<Running>, u16) {
    let mon = monitor::global();
    let dir = data_dir(args);
    for sub in ["", "logs", "brand"] {
        if let Err(e) = std::fs::create_dir_all(dir.join(sub)) {
            fatal("Borregos Performance", &format!("No se pudo crear la carpeta de datos {}:\n{e}", dir.display()));
        }
    }
    mon.set_log_file(dir.join("logs").join("borregos.log"));
    mon.info("app", &format!("Iniciando Borregos Performance {} · datos en {}", env!("CARGO_PKG_VERSION"), dir.display()));

    let db_path = dir.join("borregos.db");
    let conn = match db::open(&db_path) {
        Ok(c) => c,
        Err(e) => fatal("Borregos Performance", &format!("No se pudo abrir la base de datos:\n{}\n\n{e}", db_path.display())),
    };
    mon.info("db", &format!("Base de datos lista ({})", db_path.display()));
    let secret = load_or_create_secret(&dir).unwrap_or_else(|e| fatal("Borregos Performance", &format!("No se pudo guardar la configuración:\n{e}")));

    let state = Arc::new(server::AppState {
        db: Arc::new(Mutex::new(conn)), jwt_secret: secret, hub: Default::default(), streams: Default::default(),
        data_dir: dir.clone(), db_path, port: AtomicU16::new(0), https_port: AtomicU16::new(0), gui,
        vision: server::vision::Vision::new(&dir), live_vision: Default::default(),
    });

    // Bind on all interfaces so phones/iPads on the venue Wi-Fi can connect; fall back to any free port.
    let listener = rt.block_on(async {
        let wanted = args.port.unwrap_or(PREFERRED_PORT);
        match tokio::net::TcpListener::bind(("0.0.0.0", wanted)).await {
            Ok(l) => Ok(l),
            Err(e) if args.port.is_none() => {
                mon.warn("http", &format!("Puerto {wanted} ocupado ({e}); usando otro"));
                tokio::net::TcpListener::bind(("0.0.0.0", 0)).await
            }
            Err(e) => Err(e),
        }
    }).unwrap_or_else(|e| fatal("Borregos Performance", &format!("No se pudo iniciar el servidor local:\n{e}")));
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    state.port.store(port, std::sync::atomic::Ordering::Relaxed);

    let (tx, rx) = oneshot::channel::<()>();
    let app = server::router(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let task = rt.spawn(async move {
        let r = axum::serve(listener, app).with_graceful_shutdown(async { let _ = rx.await; }).await;
        if let Err(e) = r { monitor::global().error("http", &format!("Servidor detenido: {e}")); }
    });

    // Health check: the server must answer before the window opens.
    let healthy = rt.block_on(async {
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() { return true; }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        false
    });
    if !healthy { fatal("Borregos Performance", "El servidor local no respondió al iniciar."); }
    mon.info("http", &format!("Servidor local activo en el puerto {port}"));

    // HTTPS listener for phone cameras (self-signed certificate). Optional: without it everything else works.
    let https = rt.block_on(async {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let (cert, key) = match tls::load_or_create(&dir) { Ok(x) => x, Err(e) => { mon.warn("https", &format!("Sin HTTPS: {e}")); return None; } };
        let config = match axum_server::tls_rustls::RustlsConfig::from_pem(cert.into_bytes(), key.into_bytes()).await {
            Ok(c) => c, Err(e) => { mon.warn("https", &format!("Sin HTTPS: {e}")); return None; }
        };
        let wanted = args.https_port.unwrap_or(PREFERRED_HTTPS_PORT);
        let l = std::net::TcpListener::bind(("0.0.0.0", wanted)).or_else(|_| std::net::TcpListener::bind(("0.0.0.0", 0)));
        let l = match l { Ok(l) => l, Err(e) => { mon.warn("https", &format!("Sin HTTPS: {e}")); return None; } };
        let _ = l.set_nonblocking(true);
        let hport = l.local_addr().map(|a| a.port()).unwrap_or(0);
        let handle = axum_server::Handle::new();
        let app = server::router(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let h2 = handle.clone();
        let srv = axum_server::from_tcp_rustls(l, config);
        tokio::spawn(async move { let _ = srv.handle(h2).serve(app).await; });
        state.https_port.store(hport, std::sync::atomic::Ordering::Relaxed);
        mon.info("https", &format!("HTTPS (cámaras en el celular) en el puerto {hport}"));
        Some(handle)
    });

    (Arc::new(Running { state, shutdown: Mutex::new(Some(tx)), server_task: Mutex::new(Some(task)), https }), port)
}

fn main() {
    let args = parse_args();
    let Some(_instance_lock) = acquire_instance_lock(&data_dir(&args)) else {
        // Already open: bring the existing window to the front (Windows) and leave quietly.
        #[cfg(feature = "gui")]
        if !args.headless { focus_existing_instance(); }
        #[cfg(not(feature = "gui"))]
        eprintln!("Borregos Performance ya está abierto con esta carpeta de datos.");
        return;
    };
    // Small, fixed thread pool: enough for many devices, minimal idle cost during long matches.
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().thread_name("bp-server").build()
        .unwrap_or_else(|e| fatal("Borregos Performance", &format!("No se pudo iniciar: {e}")));

    #[cfg(feature = "gui")]
    if !args.headless {
        run_gui(&args, rt);
        return;
    }

    let (running, port) = start(&args, &rt, false);
    println!("Borregos Performance (servidor) escuchando en http://127.0.0.1:{port}");
    rt.block_on(async { let _ = tokio::signal::ctrl_c().await; });
    running.stop(&rt);
}

/// Second launch: the single-instance plugin forwards the request to the running copy, which
/// focuses its window; this process then exits without touching the database.
#[cfg(feature = "gui")]
fn focus_existing_instance() {
    let _ = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .build(tauri::generate_context!());
}

#[cfg(feature = "gui")]
fn run_gui(args: &Args, rt: tokio::runtime::Runtime) {
    use std::sync::atomic::{AtomicU32, Ordering};
    use tauri::{webview::NewWindowResponse, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

    // The window needs Microsoft Edge WebView2 (built into Windows 11 and updated Windows 10).
    // Check first so a missing runtime gets a clear message in Spanish instead of a generic one.
    if let Err(e) = tauri::webview_version() {
        fatal(
            "Borregos Performance",
            &format!(
                "No se encontró Microsoft Edge WebView2 Runtime, necesario para mostrar la aplicación.\n\n\
                 Viene incluido en Windows 11 y en Windows 10 actualizado. Para instalarlo, busca \
                 «Microsoft Edge WebView2 Runtime» (versión Evergreen) en el sitio de Microsoft, instálalo y vuelve a abrir \
                 Borregos Performance. Tus datos no se han modificado.\n\nDetalle técnico: {e}"
            ),
        );
    }
    monitor::global().info("app", &format!("WebView2 {}", tauri::webview_version().unwrap_or_default()));

    let (running, port) = start(args, &rt, true);
    let origin = format!("http://127.0.0.1:{port}");
    let url: tauri::Url = format!("{origin}{}", args.open.as_deref().unwrap_or("/")).parse().expect("url");
    static NEXT_WINDOW: AtomicU32 = AtomicU32::new(1);

    let built = tauri::Builder::default()
        // A second double-click focuses the open window instead of starting another copy.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(move |app| {
            let handle = app.handle().clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Borregos Performance")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1024.0, 680.0)
                .maximized(true)
                // Links that open a new window (e.g. "Abrir controlador") get another app window that shares
                // the session; anything outside the app is never opened.
                .on_new_window(move |target, _features| {
                    if target.as_str().starts_with(&origin) {
                        let h = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let label = format!("w{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
                            if let Err(e) = WebviewWindowBuilder::new(&h, label, WebviewUrl::External(target))
                                .title("Borregos Performance").inner_size(1180.0, 820.0).min_inner_size(400.0, 600.0).build()
                            {
                                monitor::global().error("app", &format!("No se pudo abrir la ventana: {e}"));
                            }
                        });
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            monitor::global().info("app", "Ventana principal abierta");
            Ok(())
        })
        // Closing the main window closes the whole application, secondary windows included.
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) { window.app_handle().exit(0); }
        })
        .build(tauri::generate_context!());

    let app = match built {
        Ok(app) => app,
        Err(e) => {
            running.stop(&rt);
            fatal(
                "Borregos Performance",
                &format!(
                    "No se pudo abrir la ventana de la aplicación.\n\n\
                     Borregos Performance usa Microsoft Edge WebView2, incluido en Windows 11 y en Windows 10 actualizado. \
                     Si falta, instálalo desde «Microsoft Edge WebView2 Runtime» (Evergreen) y vuelve a abrir la aplicación.\n\nDetalle: {e}"
                ),
            );
        }
    };

    let mut stopped = false;
    app.run(move |_handle, event| {
        if let RunEvent::Exit = event {
            if !stopped { stopped = true; running.stop(&rt); }
        }
    });
}
