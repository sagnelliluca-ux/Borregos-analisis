//! FFmpeg integration (same behaviour as apps/api/src/lib/media.ts).
//! Windows builds embed FFmpeg (xz-compressed) and extract it once to the data folder's `tools`.
//! Without FFmpeg the app still plays, syncs, searches and clips; only export and recording repair need it.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tokio::process::Command;

static FFMPEG: OnceLock<Option<(PathBuf, String)>> = OnceLock::new();
pub static EXPORT_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg(bp_bundled_ffmpeg)]
const BUNDLED: &[u8] = include_bytes!("../../assets/ffmpeg/ffmpeg.exe.xz");

fn command(bin: &Path) -> Command {
    let mut c = Command::new(bin);
    c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: never flash a console over the app
    c
}

/// Extract the embedded FFmpeg (first use only) and return its path.
#[cfg(bp_bundled_ffmpeg)]
fn bundled(data_dir: &Path) -> Option<PathBuf> {
    let dir = data_dir.join("tools");
    let exe = dir.join("ffmpeg-9.0.2.exe");
    if exe.is_file() { return Some(exe); }
    std::fs::create_dir_all(&dir).ok()?;
    let mut out = Vec::with_capacity(110 * 1024 * 1024);
    lzma_rs::xz_decompress(&mut std::io::Cursor::new(BUNDLED), &mut out).ok()?;
    let tmp = dir.join("ffmpeg.exe.part");
    std::fs::write(&tmp, &out).ok()?;
    std::fs::rename(&tmp, &exe).ok()?;
    crate::monitor::global().info("video", "FFmpeg preparado en la carpeta de herramientas");
    Some(exe)
}
#[cfg(not(bp_bundled_ffmpeg))]
fn bundled(_: &Path) -> Option<PathBuf> { None }

/// Resolution result if already known (None = not resolved yet).
pub fn known() -> Option<Option<String>> { FFMPEG.get().map(|o| o.as_ref().map(|(_, v)| v.clone())) }

async fn version_of(bin: &Path) -> Option<String> {
    let out = command(bin).args(["-hide_banner", "-version"]).output().await.ok()?;
    if !out.status.success() { return None; }
    let text = String::from_utf8_lossy(&out.stdout);
    Some(text.split_whitespace().nth(2).unwrap_or("desconocida").to_string())
}

/// FFmpeg path and version, resolved once: FFMPEG_PATH → embedded copy → `ffmpeg` on PATH.
pub async fn ffmpeg(data_dir: &Path) -> Option<(PathBuf, String)> {
    if let Some(v) = FFMPEG.get() { return v.clone(); }
    let mut candidates: Vec<PathBuf> = vec![];
    if let Some(p) = std::env::var_os("FFMPEG_PATH") { candidates.push(PathBuf::from(p)); }
    let dd = data_dir.to_path_buf();
    if let Ok(Some(p)) = tokio::task::spawn_blocking(move || bundled(&dd)).await { candidates.push(p); }
    candidates.push(PathBuf::from(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }));
    let mut found = None;
    for c in candidates {
        if let Some(v) = version_of(&c).await { found = Some((c, v)); break; }
    }
    let _ = FFMPEG.set(found.clone());
    found
}

async fn run(bin: &Path, args: &[String]) -> (bool, String) {
    match command(bin).args(args).output().await {
        Ok(o) => (o.status.success(), String::from_utf8_lossy(&o.stderr).chars().rev().take(20000).collect::<String>().chars().rev().collect()),
        Err(e) => (false, e.to_string()),
    }
}

pub struct Probe { pub duration_ms: Option<i64>, pub has_audio: bool }

pub async fn probe(bin: &Path, file: &Path) -> Probe {
    let (_, err) = run(bin, &["-hide_banner".into(), "-i".into(), file.display().to_string()]).await;
    let duration_ms = err.split("Duration: ").nth(1).and_then(|s| s.split(',').next()).and_then(|t| {
        let p: Vec<f64> = t.trim().split(':').filter_map(|x| x.parse().ok()).collect();
        (p.len() == 3).then(|| ((p[0] * 60.0 + p[1]) * 60.0 + p[2]) * 1000.0).map(|x| x.round() as i64)
    });
    let has_audio = err.lines().any(|l| l.contains("Stream #") && l.contains("Audio:"));
    Probe { duration_ms, has_audio }
}

/// MediaRecorder WebM has no seek index; a stream copy adds it.
pub async fn remux_recording(bin: &Path, file: &Path) -> bool {
    let tmp = file.with_extension("remux.webm");
    let (ok, _) = run(bin, &["-hide_banner".into(), "-y".into(), "-fflags".into(), "+genpts".into(), "-i".into(), file.display().to_string(),
        "-c".into(), "copy".into(), "-f".into(), "webm".into(), tmp.display().to_string()]).await;
    if !ok { let _ = tokio::fs::remove_file(&tmp).await; return false; }
    tokio::fs::rename(&tmp, file).await.is_ok()
}

pub struct Segment { pub file: PathBuf, pub start_ms: i64, pub end_ms: i64 }

/// Cut each segment (frame-accurate re-encode to 720p H.264 + AAC) and join them into one MP4.
pub async fn export_compilation(bin: &Path, segments: &[Segment], out: &Path, mut progress: impl FnMut(f64)) -> Result<(), String> {
    let work = out.with_extension("parts");
    tokio::fs::create_dir_all(&work).await.map_err(|e| e.to_string())?;
    let result = async {
        let mut parts = vec![];
        for (i, s) in segments.iter().enumerate() {
            let dur = ((s.end_ms - s.start_ms) as f64 / 1000.0).max(0.1);
            let info = probe(bin, &s.file).await;
            let part = work.join(format!("part{i:04}.mp4"));
            let audio = if info.has_audio { "0:a:0" } else { "1:a:0" };
            let args: Vec<String> = [
                "-hide_banner", "-y", "-ss", &format!("{:.3}", s.start_ms as f64 / 1000.0), "-i", &s.file.display().to_string(),
                "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", &format!("{dur:.3}"), "-map", "0:v:0", "-map", audio,
                "-vf", "scale=-2:720:flags=bicubic,fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
                "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-shortest", "-movflags", "+faststart", &part.display().to_string(),
            ].iter().map(|x| x.to_string()).collect();
            let (ok, err) = run(bin, &args).await;
            if !ok { return Err(format!("No se pudo cortar el tramo {}: {}", i + 1, last_lines(&err))); }
            parts.push(part);
            progress((i + 1) as f64 / (segments.len() + 1) as f64);
        }
        let list = work.join("list.txt");
        let body = parts.iter().map(|p| format!("file '{}'", p.display().to_string().replace('\'', "'\\''"))).collect::<Vec<_>>().join("\n");
        tokio::fs::write(&list, body).await.map_err(|e| e.to_string())?;
        let args: Vec<String> = ["-hide_banner", "-y", "-f", "concat", "-safe", "0", "-i", &list.display().to_string(), "-c", "copy", "-movflags", "+faststart", &out.display().to_string()]
            .iter().map(|x| x.to_string()).collect();
        let (ok, err) = run(bin, &args).await;
        if !ok { return Err(format!("No se pudo unir la compilación: {}", last_lines(&err))); }
        progress(1.0);
        Ok(())
    }.await;
    let _ = tokio::fs::remove_dir_all(&work).await;
    result
}

fn last_lines(s: &str) -> String { s.lines().filter(|l| !l.trim().is_empty()).rev().take(2).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ") }

#[cfg(test)]
mod tests {
    /// The embedded FFmpeg must decompress with the same decoder the app uses at run time.
    #[test]
    fn bundled_ffmpeg_decompresses() {
        let p = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/ffmpeg/ffmpeg.exe.xz");
        let Ok(xz) = std::fs::read(p) else { eprintln!("no bundled FFmpeg asset; skipped"); return };
        let mut out = Vec::new();
        lzma_rs::xz_decompress(&mut std::io::Cursor::new(xz), &mut out).expect("xz");
        assert_eq!(&out[..2], b"MZ");
        assert!(out.len() > 50_000_000);
    }
}
