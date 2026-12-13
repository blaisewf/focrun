// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::read_command::ReadCommand;

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
mod serial;

#[tauri::command]
fn controller_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
async fn controller_read(
    address: String,
    command: ReadCommand,
    can_id: Option<u8>,
    udp: bool,
) -> Result<Vec<u8>, String> {
    let address = address
        .parse()
        .map_err(|_| "Enter a numeric IP address and port, such as 127.0.0.1:65102".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || {
        if udp {
            controller_host::query_udp(address, command, can_id)
        } else {
            controller_host::query_tcp(address, command, can_id)
        }
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_exchange(
    address: String,
    payload: Vec<u8>,
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
    udp: bool,
) -> Result<Option<Vec<u8>>, String> {
    let address = address
        .parse()
        .map_err(|_| "Enter a numeric IP address and port, such as 127.0.0.1:65102".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || {
        if udp {
            controller_host::exchange_udp(address, &payload, expected_reply_id, timeout_ms)
        } else {
            controller_host::exchange_tcp(address, &payload, expected_reply_id, timeout_ms)
        }
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_collect(
    address: String,
    payload: Vec<u8>,
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
) -> Result<Vec<Vec<u8>>, String> {
    let address = address
        .parse()
        .map_err(|_| "Enter a numeric IP address and port, such as 127.0.0.1:65102".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || {
        controller_host::collect_tcp(address, &payload, reply_id, max_frames, timeout_ms)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_hub_read(
    server: String,
    vesc_id: String,
    password: String,
    command: ReadCommand,
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        controller_host::query_tcp_hub(&server, &vesc_id, &password, command, can_id)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_hub_exchange(
    server: String,
    vesc_id: String,
    password: String,
    payload: Vec<u8>,
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
) -> Result<Option<Vec<u8>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        controller_host::exchange_tcp_hub(
            &server,
            &vesc_id,
            &password,
            &payload,
            expected_reply_id,
            timeout_ms,
        )
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_hub_collect(
    server: String,
    vesc_id: String,
    password: String,
    payload: Vec<u8>,
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
) -> Result<Vec<Vec<u8>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        controller_host::collect_tcp_hub(
            &server, &vesc_id, &password, &payload, reply_id, max_frames, timeout_ms,
        )
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn controller_discover_lan(
    port: u16,
    timeout_ms: u32,
) -> Result<Vec<(String, String, String)>, String> {
    let found = tauri::async_runtime::spawn_blocking(move || {
        controller_host::discover_lan_controllers(port, timeout_ms)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    Ok(found
        .into_iter()
        .map(|entry| (entry.address, entry.hardware_name, entry.firmware))
        .collect())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    let builder = builder
        .manage(serial::SerialState::default())
        .invoke_handler(tauri::generate_handler![
            controller_platform,
            controller_read,
            controller_exchange,
            controller_collect,
            controller_hub_read,
            controller_hub_exchange,
            controller_hub_collect,
            controller_discover_lan,
            serial::serial_ports,
            serial::serial_open,
            serial::serial_read,
            serial::serial_exchange,
            serial::serial_collect,
            serial::serial_close
        ]);
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        controller_platform,
        controller_read,
        controller_exchange,
        controller_collect,
        controller_hub_read,
        controller_hub_exchange,
        controller_hub_collect,
        controller_discover_lan
    ]);
    builder
        .run(tauri::generate_context!())
        .expect("controller workbench failed to start");
}
