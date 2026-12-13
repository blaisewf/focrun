// SPDX-License-Identifier: GPL-3.0-or-later

use std::path::Path;

use controller_core::device_files::{
    DirectoryListing, FileDownload, FileEntry, FileMutation, FILE_WRITE_CHUNK_BYTES,
};
use controller_core::version::FORWARD_CAN_COMMAND;

use super::transport::CliTarget;
use super::{create_output, print_json, CommandResult};

const MAX_DOWNLOAD_BYTES: usize = 64 * 1024 * 1024;
const SD_MUTATION_TIMEOUT_MS: u32 = 5_000;

pub(super) fn ls(target: &CliTarget, path: &str) -> CommandResult {
    print_json(&list(target, path)?)
}

pub(super) fn download(target: &CliTarget, path: &str, output: &Path) -> CommandResult {
    let (parent, name) = path
        .rsplit_once('/')
        .ok_or("enter an absolute device file path")?;
    let parent = if parent.is_empty() { "/" } else { parent };
    let entry = list(target, parent)?
        .into_iter()
        .find(|entry| entry.name == name && !entry.directory)
        .ok_or("file was not found in the device directory")?;
    let mut download = FileDownload::new(path.into(), entry.size, MAX_DOWNLOAD_BYTES)?;
    let mut bytes = Vec::new();
    bytes.try_reserve_exact(entry.size as usize)?;
    while let Some(command) = download.next_request() {
        let reply = target.query(command)?;
        bytes.extend(download.accept(&reply)?);
    }
    create_output(output, &bytes)?;
    Ok(())
}

pub(super) fn upload(target: &CliTarget, local_path: &Path, device_path: &str) -> CommandResult {
    let bytes = std::fs::read(local_path)?;
    let total = u32::try_from(bytes.len()).map_err(|_| "local file is too large for SD upload")?;
    if total as usize > MAX_DOWNLOAD_BYTES {
        return Err(format!("local file exceeds {MAX_DOWNLOAD_BYTES} byte upload limit").into());
    }
    let mut offset: usize = 0;
    let mut chunks = 0usize;
    loop {
        let end = (offset + FILE_WRITE_CHUNK_BYTES).min(bytes.len());
        let mutation = FileMutation::Write {
            path: device_path,
            offset: offset as u32,
            total,
            data: &bytes[offset..end],
        };
        send_mutation(target, mutation)?;
        chunks += 1;
        offset = end;
        if offset >= bytes.len() {
            break;
        }
    }
    print_json(&serde_json::json!({
        "path": device_path,
        "bytes_written": total,
        "chunks": chunks,
    }))
}

pub(super) fn mkdir(target: &CliTarget, device_path: &str) -> CommandResult {
    send_mutation(target, FileMutation::CreateDirectory(device_path))?;
    print_json(&serde_json::json!({
        "created": device_path,
    }))
}

pub(super) fn remove(target: &CliTarget, device_path: &str) -> CommandResult {
    send_mutation(target, FileMutation::Remove(device_path))?;
    print_json(&serde_json::json!({
        "removed": device_path,
    }))
}

fn send_mutation(target: &CliTarget, mutation: FileMutation<'_>) -> CommandResult {
    let payload = wrap_can(target.can_id, mutation.request()?);
    let reply = target
        .exchange_raw(&payload, Some(mutation.id()), SD_MUTATION_TIMEOUT_MS)?
        .ok_or("controller did not reply to SD file mutation")?;
    mutation.accept(&reply)?;
    Ok(())
}

fn wrap_can(can_id: Option<u8>, payload: Vec<u8>) -> Vec<u8> {
    match can_id {
        None => payload,
        Some(node) => {
            let mut forwarded = Vec::with_capacity(payload.len() + 2);
            forwarded.push(FORWARD_CAN_COMMAND);
            forwarded.push(node);
            forwarded.extend_from_slice(&payload);
            forwarded
        }
    }
}

fn list(target: &CliTarget, path: &str) -> Result<Vec<FileEntry>, Box<dyn std::error::Error>> {
    let mut listing = DirectoryListing::new(path.into())?;
    let mut entries = Vec::new();
    while let Some(command) = listing.next_request() {
        let reply = target.query(command)?;
        entries.extend(listing.accept(&reply)?);
    }
    entries.sort_by_cached_key(|entry| (entry.name.to_lowercase(), entry.name.clone()));
    Ok(entries)
}
