// SPDX-License-Identifier: GPL-3.0-or-later
// Wire layout based on VESC Tool commands.cpp and VESC Express main/commands.c.
// Copyright Benjamin Vedder and contributors.

use std::collections::BTreeSet;

use serde::Serialize;

use crate::read_command::ReadCommand;

pub const FILE_LIST: u8 = 140;
pub const FILE_READ: u8 = 141;
const MAX_NAME_BYTES: usize = 255;
const MAX_PATH_BYTES: usize = 1024;
const MAX_DIRECTORY_ENTRIES: usize = 100_000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DeviceFileError {
    #[error("use an absolute device path with valid file names")]
    InvalidPath,
    #[error("unexpected device file reply")]
    WrongCommand,
    #[error("invalid device file reply field {0}")]
    InvalidField(&'static str),
    #[error("directory pagination made no progress")]
    DirectoryStalled,
    #[error("directory exceeds {MAX_DIRECTORY_ENTRIES} entries")]
    DirectoryTooLarge,
    #[error("device file size changed during the download")]
    SizeChanged,
    #[error("the file exceeds the download limit of {0} bytes")]
    DownloadTooLarge(usize),
    #[error("the device file reply does not continue this download")]
    WrongOffset,
    #[error("the device returned an empty or oversized file chunk")]
    InvalidChunk,
    #[error("the device file operation is already complete")]
    Complete,
}

pub(crate) fn valid_path(path: &str) -> bool {
    path == "/"
        || (path.len() <= MAX_PATH_BYTES
            && path
                .strip_prefix('/')
                .is_some_and(|path| path.split('/').all(valid_file_name)))
}

fn valid_file_name(name: &str) -> bool {
    name != "." && name != ".." && valid_marker(name, false)
}

pub(crate) fn valid_marker(name: &str, allow_empty: bool) -> bool {
    (allow_empty || !name.is_empty())
        && name.len() <= MAX_NAME_BYTES
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub directory: bool,
    /// Byte length for a regular file, entry count for a directory.
    pub size: u32,
}

pub struct DirectoryListing {
    path: String,
    marker: Option<String>,
    names: BTreeSet<String>,
}

impl DirectoryListing {
    pub fn new(path: String) -> Result<Self, DeviceFileError> {
        if !valid_path(&path) {
            return Err(DeviceFileError::InvalidPath);
        }
        Ok(Self {
            path,
            marker: Some(String::new()),
            names: BTreeSet::new(),
        })
    }

    pub fn next_request(&self) -> Option<ReadCommand> {
        Some(ReadCommand::FileList {
            path: self.path.clone(),
            after: self.marker.clone()?,
        })
    }

    pub fn accept(&mut self, payload: &[u8]) -> Result<Vec<FileEntry>, DeviceFileError> {
        if self.marker.is_none() {
            return Err(DeviceFileError::Complete);
        }
        let mut bytes = payload
            .strip_prefix(&[FILE_LIST])
            .ok_or(DeviceFileError::WrongCommand)?;
        let more = boolean(&mut bytes, "has more pages")?;
        let mut page_names = BTreeSet::new();
        let mut entries = Vec::new();
        while !bytes.is_empty() {
            let directory = boolean(&mut bytes, "directory flag")?;
            let size = nonnegative(&mut bytes, "entry size")?;
            let name = string(&mut bytes)?;
            if !valid_marker(name, false) {
                return Err(DeviceFileError::InvalidField("entry name"));
            }
            if self.names.contains(name) || !page_names.insert(name.to_owned()) {
                return Err(DeviceFileError::DirectoryStalled);
            }
            entries.push(FileEntry {
                name: name.into(),
                directory,
                size,
            });
        }
        if self.names.len() + page_names.len() > MAX_DIRECTORY_ENTRIES {
            return Err(DeviceFileError::DirectoryTooLarge);
        }
        let marker = if more {
            Some(
                entries
                    .last()
                    .ok_or(DeviceFileError::DirectoryStalled)?
                    .name
                    .clone(),
            )
        } else {
            None
        };
        entries.retain(|entry| valid_file_name(&entry.name));
        self.names.extend(page_names);
        self.marker = marker;
        Ok(entries)
    }
}

pub struct FileDownload {
    path: String,
    length: u32,
    offset: Option<u32>,
}

impl FileDownload {
    pub fn new(path: String, listing_size: u32, limit: usize) -> Result<Self, DeviceFileError> {
        if !valid_path(&path) || path == "/" {
            return Err(DeviceFileError::InvalidPath);
        }
        let limit = limit.min(i32::MAX as usize);
        if listing_size as usize > limit {
            return Err(DeviceFileError::DownloadTooLarge(limit));
        }
        Ok(Self {
            path,
            length: listing_size,
            offset: Some(0),
        })
    }

    pub fn next_request(&self) -> Option<ReadCommand> {
        Some(ReadCommand::FileRead {
            path: self.path.clone(),
            offset: self.offset?,
        })
    }

    pub fn accept<'a>(&mut self, payload: &'a [u8]) -> Result<&'a [u8], DeviceFileError> {
        let expected = self.offset.ok_or(DeviceFileError::Complete)?;
        let mut bytes = payload
            .strip_prefix(&[FILE_READ])
            .ok_or(DeviceFileError::WrongCommand)?;
        let offset = nonnegative(&mut bytes, "offset")?;
        let length = nonnegative(&mut bytes, "file size")?;
        if expected != offset {
            return Err(DeviceFileError::WrongOffset);
        }
        if self.length != length {
            return Err(DeviceFileError::SizeChanged);
        }
        let chunk_size = u32::try_from(bytes.len()).map_err(|_| DeviceFileError::InvalidChunk)?;
        let end = offset
            .checked_add(chunk_size)
            .filter(|&end| end <= length)
            .ok_or(DeviceFileError::InvalidChunk)?;
        if end == offset && end != length {
            return Err(DeviceFileError::InvalidChunk);
        }
        self.offset = (end < length).then_some(end);
        Ok(bytes)
    }
}

fn boolean(bytes: &mut &[u8], name: &'static str) -> Result<bool, DeviceFileError> {
    let (&flag, rest) = bytes
        .split_first()
        .ok_or(DeviceFileError::InvalidField(name))?;
    if flag > 1 {
        return Err(DeviceFileError::InvalidField(name));
    }
    *bytes = rest;
    Ok(flag == 1)
}

fn nonnegative(bytes: &mut &[u8], name: &'static str) -> Result<u32, DeviceFileError> {
    let (value, rest) = bytes
        .split_first_chunk()
        .ok_or(DeviceFileError::InvalidField(name))?;
    let value = u32::try_from(i32::from_be_bytes(*value))
        .map_err(|_| DeviceFileError::InvalidField(name))?;
    *bytes = rest;
    Ok(value)
}

fn string<'a>(bytes: &mut &'a [u8]) -> Result<&'a str, DeviceFileError> {
    let end = bytes
        .iter()
        .position(|&b| b == 0)
        .ok_or(DeviceFileError::InvalidField("entry name"))?;
    let name = std::str::from_utf8(&bytes[..end])
        .map_err(|_| DeviceFileError::InvalidField("entry name"))?;
    *bytes = &bytes[end + 1..];
    Ok(name)
}
