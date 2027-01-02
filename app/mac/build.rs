fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["note_show", "note_state", "note_ask", "note_settings", "mic_settings"]))).unwrap();
}
