//! Live streaming (same contract as apps/api/src/lib/stream.ts): the phone camera's recording part flagged
//! `stream` is piped into FFmpeg, which adds the scoreboard overlay (a transparent PNG drawn by the browser,
//! fed twice per second through a local TCP socket) and pushes H.264/AAC to every RTMP(S) destination at
//! once (tee muxer; a failing destination does not stop the others). Stream keys stay in memory only.
use super::St;
use axum::body::Bytes;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, sync::{mpsc, oneshot, watch}};

#[derive(Clone)]
pub struct Dest { pub name: String, pub platform: String, pub url: String }
#[derive(Clone)]
pub struct Config { pub destinations: Vec<Dest>, pub format: String, pub quality: String, pub overlay: Value, pub camera_id: Option<String> }

struct State {
    status: &'static str,
    config: Option<Config>,
    overlay: Value,
    video_id: Option<String>,
    started_at: Option<i64>,
    error: Option<String>,
    failed: Vec<String>,
    stats: Value,
    gen: u64,
    stdin: Option<mpsc::UnboundedSender<Option<Bytes>>>,
    kill: Option<oneshot::Sender<()>>,
    feed_stop: Option<watch::Sender<bool>>,
    stopping: bool,
    png: Arc<Mutex<Vec<u8>>>,
}

pub fn default_overlay() -> Value { json!({ "show": true, "position": "tl", "sets": true, "serve": true, "title": "" }) }
fn empty_stats() -> Value { json!({ "kbps": null, "fps": null, "speed": null, "seconds": 0 }) }

/// 1×1 transparent PNG used until the first real overlay arrives (FFmpeg scales it to the frame).
const EMPTY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0x60, 0x60, 0x60, 0xF8,
    0x5F, 0x0F, 0x00, 0x02, 0x87, 0x01, 0x80, 0xEB, 0x47, 0xBA, 0x92, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

#[derive(Default)]
pub struct Streams { inner: Mutex<HashMap<String, State>> }

fn new_state() -> State {
    State { status: "idle", config: None, overlay: default_overlay(), video_id: None, started_at: None, error: None, failed: vec![],
        stats: empty_stats(), gen: 0, stdin: None, kill: None, feed_stop: None, stopping: false, png: Arc::new(Mutex::new(EMPTY_PNG.to_vec())) }
}

/// Hide the stream key: scheme and host only.
pub fn mask_url(u: &str) -> String {
    match u.split_once("://") {
        Some((scheme, rest)) => format!("{scheme}://{}/…", rest.split('/').next().unwrap_or("")),
        None => "…".into(),
    }
}

/// FFmpeg arguments (identical to ffmpegArgs in apps/api/src/lib/stream.ts).
pub fn ffmpeg_args(c: &Config, mime: &str, has_audio: bool, overlay_port: u16) -> Vec<String> {
    let big = c.quality == "1080p";
    let portrait = c.format == "portrait";
    let (w, h) = if portrait { if big { (1080, 1920) } else { (720, 1280) } } else if big { (1920, 1080) } else { (1280, 720) };
    let kbps = if big { 6000 } else { 3500 };
    let fmt = if mime.contains("mp4") { "mp4" } else { "matroska" };
    let fit = if portrait {
        format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}")
    } else {
        format!("scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2")
    };
    let mut a: Vec<String> = [
        "-hide_banner", "-loglevel", "warning", "-stats_period", "1", "-progress", "pipe:1",
        "-fflags", "+genpts", "-analyzeduration", "2000000", "-probesize", "1000000", "-thread_queue_size", "1024",
        "-f", fmt, "-i", "pipe:0", "-thread_queue_size", "64", "-f", "image2pipe", "-framerate", "2",
    ].iter().map(|s| s.to_string()).collect();
    a.push("-i".into());
    a.push(format!("tcp://127.0.0.1:{overlay_port}"));
    if !has_audio { a.extend(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"].map(String::from)); }
    a.push("-filter_complex".into());
    a.push(format!("[0:v]{fit},setsar=1,fps=30,format=yuv420p[base];[1:v]scale={w}:{h},format=rgba[ov];[base][ov]overlay=0:0:eof_action=repeat:repeatlast=1,format=yuv420p[v]"));
    a.extend(["-map", "[v]", "-map", if has_audio { "0:a:0?" } else { "2:a:0" }].map(String::from));
    a.extend(["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency"].map(String::from));
    a.extend(["-b:v".to_string(), format!("{kbps}k"), "-maxrate".into(), format!("{kbps}k"), "-bufsize".into(), format!("{}k", kbps * 2)]);
    a.extend(["-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-flags", "+global_header", "-f", "tee"].map(String::from));
    a.push(c.destinations.iter().map(|d| format!("[f=flv:onfail=ignore]{}", d.url)).collect::<Vec<_>>().join("|"));
    a
}

fn friendly_error(msg: &str) -> String {
    let short: String = msg.chars().take(160).collect();
    if ["All tee outputs failed", "Connection refused", "Input/output error", "Broken pipe", "Server returned 4"].iter().any(|k| msg.contains(k)) {
        return format!("Ningún destino aceptó la transmisión: revisa la URL y la clave del stream. ({short})");
    }
    if ["Invalid data found", "could not find codec", "EBML"].iter().any(|k| msg.contains(k)) {
        return format!("El video de la cámara no se pudo leer. ({short})");
    }
    if msg.is_empty() { "FFmpeg se detuvo inesperadamente".into() } else { msg.chars().take(240).collect() }
}

impl Streams {
    fn with<R>(&self, mid: &str, f: impl FnOnce(&mut State) -> R) -> R {
        let mut m = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        f(m.entry(mid.to_string()).or_insert_with(new_state))
    }

    /// What every device may see (no stream keys).
    pub fn public(&self, mid: &str) -> Value {
        self.with(mid, |s| {
            let dests: Vec<Value> = s.config.as_ref().map(|c| c.destinations.iter().map(|d| json!({
                "name": d.name, "platform": d.platform, "target": mask_url(&d.url), "failed": s.failed.contains(&d.name),
            })).collect()).unwrap_or_default();
            json!({
                "status": s.status, "overlay": s.overlay, "videoId": s.video_id, "startedAt": s.started_at, "error": s.error,
                "format": s.config.as_ref().map(|c| c.format.clone()).unwrap_or_else(|| "landscape".into()),
                "quality": s.config.as_ref().map(|c| c.quality.clone()).unwrap_or_else(|| "720p".into()),
                "stats": s.stats, "destinations": dests, "cameraId": s.config.as_ref().and_then(|c| c.camera_id.clone()),
            })
        })
    }

    fn push(st: &St, mid: &str) { st.hub.send_public(mid, &json!({ "type": "stream", "stream": st.streams.public(mid) })); }

    fn kill_proc(s: &mut State) {
        s.stdin = None;
        if let Some(k) = s.kill.take() { let _ = k.send(()); }
        if let Some(f) = s.feed_stop.take() { let _ = f.send(true); }
    }

    pub fn start(st: &St, mid: &str, config: Config) -> Value {
        st.streams.with(mid, |s| {
            Self::kill_proc(s);
            s.overlay = config.overlay.clone();
            s.config = Some(config);
            s.status = "waiting"; s.video_id = None; s.started_at = None; s.error = None; s.failed.clear(); s.stats = empty_stats(); s.stopping = false;
        });
        crate::monitor::global().info("stream", "Transmisión preparada");
        Self::push(st, mid);
        st.streams.public(mid)
    }

    pub fn stop(st: &St, mid: &str) -> Value {
        st.streams.with(mid, |s| {
            s.stopping = true;
            // Close stdin so FFmpeg flushes; force-kill after 5 s.
            s.stdin = None;
            if let Some(k) = s.kill.take() {
                tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(5)).await; let _ = k.send(()); });
            }
            if let Some(f) = s.feed_stop.take() { let _ = f.send(true); }
            s.status = if s.status == "waiting" { "idle" } else { "ended" };
            s.video_id = None;
        });
        crate::monitor::global().info("stream", "Transmisión detenida");
        Self::push(st, mid);
        st.streams.public(mid)
    }

    pub fn set_overlay_prefs(st: &St, mid: &str, prefs: Value) -> Value {
        st.streams.with(mid, |s| { s.overlay = prefs.clone(); if let Some(c) = s.config.as_mut() { c.overlay = prefs; } });
        Self::push(st, mid);
        st.streams.public(mid)
    }

    pub fn set_overlay_image(&self, mid: &str, png: Vec<u8>) {
        let slot = self.with(mid, |s| s.png.clone());
        *slot.lock().unwrap_or_else(|e| e.into_inner()) = png;
    }

    /// Chunk of a recording part: also goes to FFmpeg when that part is being streamed.
    pub fn feed(&self, video_id: &str, chunk: Bytes) {
        let m = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        for s in m.values() {
            if s.video_id.as_deref() == Some(video_id) { if let Some(tx) = &s.stdin { let _ = tx.send(Some(chunk.clone())); } }
        }
    }

    /// The streamed part ended (camera stopped): FFmpeg flushes and finishes.
    pub fn video_ended(st: &St, video_id: &str) {
        let mids: Vec<String> = {
            let mut m = st.streams.inner.lock().unwrap_or_else(|e| e.into_inner());
            m.iter_mut().filter(|(_, s)| s.video_id.as_deref() == Some(video_id)).map(|(k, s)| {
                s.stopping = true; s.stdin = None; s.video_id = None; k.clone()
            }).collect()
        };
        for mid in mids { Self::push(st, &mid); }
    }

    /// A camera created a recording part flagged for streaming: start FFmpeg on it if a stream is armed.
    pub async fn attach(st: &St, mid: &str, video_id: &str, mime: &str, has_audio: bool) -> bool {
        let (config, png) = match st.streams.with(mid, |s| {
            if !["waiting", "live", "starting", "error"].contains(&s.status) { return None; }
            Self::kill_proc(s);
            s.config.clone().map(|c| (c, s.png.clone()))
        }) { Some(x) => x, None => return false };
        let Some((bin, _)) = super::media::ffmpeg(&st.data_dir).await else {
            st.streams.with(mid, |s| { s.status = "error"; s.error = Some("FFmpeg no está disponible en este equipo".into()); });
            Self::push(st, mid);
            return false;
        };
        // Overlay feed: the latest PNG twice per second to whoever connects (FFmpeg).
        let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await else { return false };
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let (feed_tx, feed_rx) = watch::channel(false);
        {
            let png = png.clone();
            let mut stop = feed_rx.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = stop.changed() => break,
                        acc = listener.accept() => {
                            let Ok((mut sock, _)) = acc else { break };
                            let _ = sock.set_nodelay(true);
                            let png = png.clone();
                            let mut stop2 = feed_rx.clone();
                            tokio::spawn(async move {
                                let mut t = tokio::time::interval(Duration::from_millis(500));
                                loop {
                                    tokio::select! {
                                        _ = stop2.changed() => break,
                                        _ = t.tick() => {
                                            let bytes = png.lock().unwrap_or_else(|e| e.into_inner()).clone();
                                            if sock.write_all(&bytes).await.is_err() { break; }
                                        }
                                    }
                                }
                            });
                        }
                    }
                }
            });
        }
        let args = ffmpeg_args(&config, mime, has_audio, port);
        let mut cmd = tokio::process::Command::new(&bin);
        cmd.args(&args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = feed_tx.send(true);
                st.streams.with(mid, |s| { s.status = "error"; s.error = Some(format!("No se pudo iniciar FFmpeg: {e}")); });
                Self::push(st, mid);
                return false;
            }
        };
        let mut stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (tx, mut rx) = mpsc::unbounded_channel::<Option<Bytes>>();
        let (kill_tx, kill_rx) = oneshot::channel::<()>();
        let gen = st.streams.with(mid, |s| {
            s.gen += 1;
            s.stdin = Some(tx); s.kill = Some(kill_tx); s.feed_stop = Some(feed_tx);
            s.video_id = Some(video_id.to_string()); s.status = "starting"; s.error = None; s.failed.clear(); s.stopping = false;
            s.started_at = Some(chrono::Utc::now().timestamp_millis()); s.stats = empty_stats();
            s.gen
        });
        crate::monitor::global().info("stream", "FFmpeg de transmisión iniciado");
        Self::push(st, mid);
        // stdin writer: chunks in order; None or a dropped sender closes stdin (FFmpeg flushes and exits).
        tokio::spawn(async move {
            while let Some(Some(b)) = rx.recv().await {
                if let Some(w) = stdin.as_mut() { if w.write_all(&b).await.is_err() { break; } }
            }
            drop(stdin.take());
        });
        // Progress (key=value lines on stdout).
        if let Some(out) = stdout {
            let (st2, mid2) = (st.clone(), mid.to_string());
            tokio::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                let mut kv: HashMap<String, String> = HashMap::new();
                while let Ok(Some(l)) = lines.next_line().await {
                    if let Some((k, v)) = l.split_once('=') { kv.insert(k.trim().into(), v.trim().into()); }
                    if !l.starts_with("progress=") { continue; }
                    let us: f64 = kv.get("out_time_us").and_then(|v| v.parse().ok()).unwrap_or(0.0);
                    if us <= 0.0 { continue; }
                    let num = |k: &str| kv.get(k).and_then(|v| v.trim_end_matches("kbits/s").trim_end_matches('x').trim().parse::<f64>().ok());
                    let went_live = st2.streams.with(&mid2, |s| {
                        if s.gen != gen { return None; }
                        s.stats = json!({ "kbps": num("bitrate").map(|x| x.round()), "fps": num("fps"), "speed": num("speed"), "seconds": (us / 1e6).round() });
                        let first = s.status == "starting";
                        if first { s.status = "live"; }
                        Some(first)
                    });
                    match went_live { None => break, Some(true) => crate::monitor::global().info("stream", "Transmisión en vivo"), _ => {} }
                    Self::push(&st2, &mid2);
                }
            });
        }
        // Errors: "Slave muxer #N failed" = that destination is down, the others continue.
        let last_err = Arc::new(Mutex::new(String::new()));
        if let Some(err) = stderr {
            let (st2, mid2, last) = (st.clone(), mid.to_string(), last_err.clone());
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    { let mut le = last.lock().unwrap_or_else(|e| e.into_inner()); *le = format!("{}\n{l}", le).lines().rev().take(2).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" · "); }
                    if let Some(i) = l.find("Slave muxer #") {
                        let n: usize = l[i + 13..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(usize::MAX);
                        let changed = st2.streams.with(&mid2, |s| {
                            let name = s.config.as_ref().and_then(|c| c.destinations.get(n)).map(|d| d.name.clone());
                            match name { Some(nm) if s.gen == gen && !s.failed.contains(&nm) => { s.failed.push(nm); true } _ => false }
                        });
                        if changed { crate::monitor::global().warn("stream", "Un destino de la transmisión falló"); Self::push(&st2, &mid2); }
                    }
                }
            });
        }
        // Exit.
        {
            let (st2, mid2) = (st.clone(), mid.to_string());
            tokio::spawn(async move {
                let status = tokio::select! {
                    r = child.wait() => r.ok(),
                    _ = kill_rx => { let _ = child.kill().await; None }
                };
                let last = last_err.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let report = st2.streams.with(&mid2, |s| {
                    if s.gen != gen { return false; }
                    s.stdin = None; s.kill = None;
                    if let Some(f) = s.feed_stop.take() { let _ = f.send(true); }
                    let ok = status.map(|x| x.success()).unwrap_or(false);
                    if s.stopping || ok { if s.status != "idle" { s.status = "ended"; } }
                    else { s.status = "error"; s.error = Some(friendly_error(&last)); }
                    true
                });
                if report {
                    if !last.is_empty() { crate::monitor::global().warn("stream", &format!("FFmpeg: {last}")); }
                    Self::push(&st2, &mid2);
                }
            });
        }
        true
    }
}
