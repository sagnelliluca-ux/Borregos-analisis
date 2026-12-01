fn main() {
    #[cfg(feature = "gui")]
    tauri_build::build();
    println!("cargo:rerun-if-changed=../web/dist");
    println!("cargo:rerun-if-changed=assets");
    // FFmpeg is embedded in the Windows build when scripts/build-windows.sh has fetched it.
    println!("cargo::rustc-check-cfg=cfg(bp_bundled_ffmpeg)");
    let target_windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    if target_windows && std::path::Path::new("assets/ffmpeg/ffmpeg.exe.xz").is_file() {
        println!("cargo::rustc-cfg=bp_bundled_ffmpeg");
    }
}
