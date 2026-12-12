fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "controller_platform",
            "controller_read",
            "controller_exchange",
            "controller_collect",
            "serial_ports",
            "serial_open",
            "serial_read",
            "serial_exchange",
            "serial_collect",
            "serial_close",
        ]),
    ))
    .expect("Tauri build setup failed");
}
