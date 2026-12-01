fn main() {
    #[cfg(feature = "gui")]
    tauri_build::build();
    println!("cargo:rerun-if-changed=../web/dist");
    println!("cargo:rerun-if-changed=assets");
}
