// SPDX-License-Identifier: GPL-3.0-or-later

use std::sync::{Arc, Mutex};

use controller_core::read_command::ReadCommand;
use controller_host::serial::{ports, SerialLink};
use tauri::State;

#[derive(Default)]
pub struct SerialState(Arc<Mutex<Slot>>);

#[derive(Default)]
struct Slot {
    generation: u32,
    link: Option<SerialLink>,
}

#[tauri::command]
pub async fn serial_ports() -> Result<Vec<(String, Option<String>)>, String> {
    blocking(ports).await
}

#[tauri::command]
pub async fn serial_open(
    path: String,
    baud_rate: u32,
    state: State<'_, SerialState>,
) -> Result<u32, String> {
    let slot = Arc::clone(&state.0);
    blocking(move || {
        let mut state = slot
            .lock()
            .map_err(|_| std::io::Error::other("serial state lock is unavailable"))?;
        let link = SerialLink::open(&path, baud_rate)?;
        state.generation = state.generation.wrapping_add(1);
        state.link = Some(link);
        Ok(state.generation)
    })
    .await
}

#[tauri::command]
pub async fn serial_read(
    generation: u32,
    command: ReadCommand,
    can_id: Option<u8>,
    state: State<'_, SerialState>,
) -> Result<Vec<u8>, String> {
    let slot = Arc::clone(&state.0);
    blocking(move || {
        let mut state = slot
            .lock()
            .map_err(|_| std::io::Error::other("serial state lock is unavailable"))?;
        if state.generation != generation {
            return Err(inactive_session());
        }
        state
            .link
            .as_mut()
            .ok_or_else(inactive_session)?
            .read(command, can_id)
    })
    .await
}

#[tauri::command]
pub async fn serial_exchange(
    generation: u32,
    payload: Vec<u8>,
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
    state: State<'_, SerialState>,
) -> Result<Option<Vec<u8>>, String> {
    let slot = Arc::clone(&state.0);
    blocking(move || {
        let mut state = slot
            .lock()
            .map_err(|_| std::io::Error::other("serial state lock is unavailable"))?;
        if state.generation != generation {
            return Err(inactive_session());
        }
        state
            .link
            .as_mut()
            .ok_or_else(inactive_session)?
            .exchange_raw(&payload, expected_reply_id, timeout_ms)
    })
    .await
}

#[tauri::command]
pub async fn serial_collect(
    generation: u32,
    payload: Vec<u8>,
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
    state: State<'_, SerialState>,
) -> Result<Vec<Vec<u8>>, String> {
    let slot = Arc::clone(&state.0);
    blocking(move || {
        let mut state = slot
            .lock()
            .map_err(|_| std::io::Error::other("serial state lock is unavailable"))?;
        if state.generation != generation {
            return Err(inactive_session());
        }
        state
            .link
            .as_mut()
            .ok_or_else(inactive_session)?
            .collect_frames(&payload, reply_id, max_frames, timeout_ms)
    })
    .await
}

#[tauri::command]
pub async fn serial_close(generation: u32, state: State<'_, SerialState>) -> Result<(), String> {
    let slot = Arc::clone(&state.0);
    blocking(move || {
        let mut state = slot
            .lock()
            .map_err(|_| std::io::Error::other("serial state lock is unavailable"))?;
        if state.generation == generation {
            state.link = None;
        }
        Ok(())
    })
    .await
}

fn inactive_session() -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::NotConnected,
        "serial connection is no longer active",
    )
}

async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}
