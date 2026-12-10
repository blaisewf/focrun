// SPDX-License-Identifier: GPL-3.0-or-later
// Indexed schema exchange based on VESC firmware conf_custom.c.

use crate::read_command::ReadCommand;

pub const CUSTOM_CONFIG_XML: u8 = 92;
pub const CUSTOM_CONFIG: u8 = 93;
pub const CUSTOM_CONFIG_DEFAULT: u8 = 94;
pub const CHUNK_BYTES: usize = 400;
const FIRST_CHUNK: usize = 10;
pub(crate) const MAX_COMPRESSED_BYTES: usize = (2 * 1024 + 64) * 1024;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CustomSchemaError {
    #[error("custom schema reply does not match the requested index or offset")]
    WrongChunk,
    #[error("custom schema returned an invalid size or changed size during download")]
    Size,
    #[error("custom schema chunk length does not match the request")]
    ChunkLength,
    #[error("custom schema is incomplete")]
    Incomplete,
}

pub struct CustomSchemaDownload {
    index: u8,
    total: Option<usize>,
    bytes: Vec<u8>,
}

impl CustomSchemaDownload {
    pub fn new(index: u8) -> Self {
        Self {
            index,
            total: None,
            bytes: Vec::new(),
        }
    }

    pub fn next_request(&self) -> Option<ReadCommand> {
        let length = match self.total {
            None => FIRST_CHUNK,
            Some(total) if self.bytes.len() < total => (total - self.bytes.len()).min(CHUNK_BYTES),
            Some(_) => return None,
        };
        Some(ReadCommand::CustomSchema {
            index: self.index,
            length: length as u32,
            offset: self.bytes.len() as u32,
        })
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<(), CustomSchemaError> {
        let Some(command @ ReadCommand::CustomSchema { length, .. }) = self.next_request() else {
            return Err(CustomSchemaError::WrongChunk);
        };
        let body = command
            .reply_body(reply)
            .ok_or(CustomSchemaError::WrongChunk)?;
        let (header, bytes) = body
            .split_first_chunk::<8>()
            .ok_or(CustomSchemaError::WrongChunk)?;
        let [a, b, c, d, _, _, _, _] = *header;
        let total = u32::from_be_bytes([a, b, c, d]) as usize;
        if !(FIRST_CHUNK..=MAX_COMPRESSED_BYTES).contains(&total)
            || self.total.is_some_and(|known| known != total)
        {
            return Err(CustomSchemaError::Size);
        }
        if bytes.len() != length as usize || self.bytes.len() + bytes.len() > total {
            return Err(CustomSchemaError::ChunkLength);
        }
        self.total = Some(total);
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    pub fn finish(self) -> Result<Vec<u8>, CustomSchemaError> {
        if self.total != Some(self.bytes.len()) {
            return Err(CustomSchemaError::Incomplete);
        }
        Ok(self.bytes)
    }
}
