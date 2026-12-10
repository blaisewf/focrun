// SPDX-License-Identifier: GPL-3.0-or-later

use std::net::SocketAddr;
use std::path::Path;

use controller_core::device_files::{DirectoryListing, FileDownload, FileEntry};
use controller_host::query_tcp;

use super::{create_output, print_json, CommandResult};

const MAX_DOWNLOAD_BYTES: usize = 64 * 1024 * 1024;

pub(super) fn ls(address: SocketAddr, can_id: Option<u8>, path: &str) -> CommandResult {
    print_json(&list(address, can_id, path)?)
}

pub(super) fn download(
    address: SocketAddr,
    can_id: Option<u8>,
    path: &str,
    output: &Path,
) -> CommandResult {
    let (parent, name) = path
        .rsplit_once('/')
        .ok_or("enter an absolute device file path")?;
    let parent = if parent.is_empty() { "/" } else { parent };
    let entry = list(address, can_id, parent)?
        .into_iter()
        .find(|entry| entry.name == name && !entry.directory)
        .ok_or("file was not found in the device directory")?;
    let mut download = FileDownload::new(path.into(), entry.size, MAX_DOWNLOAD_BYTES)?;
    let mut bytes = Vec::new();
    bytes.try_reserve_exact(entry.size as usize)?;
    while let Some(command) = download.next_request() {
        let reply = query_tcp(address, command, can_id)?;
        bytes.extend(download.accept(&reply)?);
    }
    create_output(output, &bytes)?;
    Ok(())
}

fn list(
    address: SocketAddr,
    can_id: Option<u8>,
    path: &str,
) -> Result<Vec<FileEntry>, Box<dyn std::error::Error>> {
    let mut listing = DirectoryListing::new(path.into())?;
    let mut entries = Vec::new();
    while let Some(command) = listing.next_request() {
        let reply = query_tcp(address, command, can_id)?;
        entries.extend(listing.accept(&reply)?);
    }
    entries.sort_by_cached_key(|entry| (entry.name.to_lowercase(), entry.name.clone()));
    Ok(entries)
}
