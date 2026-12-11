// SPDX-License-Identifier: GPL-3.0-or-later
// Source and import container based on VESC Tool's CodeLoader.

use crate::package::{take32, terminated, PackageError};
use crate::read_command::ReadCommand;

const MAX_IMPORTS: usize = 499;
const MAX_BUNDLE: usize = 32 * 1024 * 1024;
pub const READ_CODE: u8 = 130;
pub(crate) const READ_CHUNK: u32 = 400;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LispReadError {
    #[error("LispBM reply does not match the requested offset")]
    WrongChunk,
    #[error("controller reported an invalid LispBM size or changed size during the read")]
    Size,
    #[error("LispBM reply contains a different number of bytes than requested")]
    ChunkLength,
}

/// Tracks a read of the entire stored program, including imports or bytecode.
#[derive(Default)]
pub struct LispCodeRead {
    total: Option<u32>,
    offset: u32,
}

impl LispCodeRead {
    pub fn next_request(&self) -> Option<ReadCommand> {
        // The firmware returns size and offset even for a zero-byte probe.
        // This also works when the stored program is shorter than one chunk.
        let length = match self.total {
            None => 0,
            Some(total) if self.offset < total => (total - self.offset).min(READ_CHUNK),
            Some(_) => return None,
        };
        Some(ReadCommand::LispCode {
            length,
            offset: self.offset,
        })
    }

    pub fn accept<'a>(&mut self, reply: &'a [u8]) -> Result<&'a [u8], LispReadError> {
        let Some(command @ ReadCommand::LispCode { length, .. }) = self.next_request() else {
            return Err(LispReadError::WrongChunk);
        };
        let body = command.reply_body(reply).ok_or(LispReadError::WrongChunk)?;
        let (header, bytes) = body
            .split_first_chunk::<8>()
            .ok_or(LispReadError::WrongChunk)?;
        let [a, b, c, d, _, _, _, _] = *header;
        let total = u32::from_be_bytes([a, b, c, d]);
        if total as usize > MAX_BUNDLE || self.total.is_some_and(|known| known != total) {
            return Err(LispReadError::Size);
        }
        if bytes.len() != length as usize {
            return Err(LispReadError::ChunkLength);
        }
        self.total = Some(total);
        self.offset += length;
        Ok(bytes)
    }
}

#[cfg(test)]
mod read_tests {
    use super::*;

    #[test]
    fn rejects_uncorrelated_or_partial_chunks_without_advancing() {
        let mut read = LispCodeRead::default();
        let probe = read.next_request().unwrap();
        assert_eq!(probe.request(Some(7)), [34, 7, 130, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(
            read.accept(&[130, 255, 255, 255, 255, 0, 0, 0, 0]),
            Err(LispReadError::Size)
        );
        assert!(read
            .accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0])
            .unwrap()
            .is_empty());
        let request = read.next_request().unwrap();
        assert_eq!(request.request(None), [130, 0, 0, 0, 2, 0, 0, 0, 0]);
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 1, 0, 255]),
            Err(LispReadError::WrongChunk)
        );
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 3, 0, 0, 0, 0, 0, 255]),
            Err(LispReadError::Size)
        );
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0, 0]),
            Err(LispReadError::ChunkLength)
        );
        assert_eq!(read.next_request(), Some(request));
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0, 0, 255]).unwrap(),
            [0, 255]
        );
        assert_eq!(read.next_request(), None);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LispImport {
    pub tag: String,
    /// File payload without the additional trailing zero used by the loader.
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LispSource {
    pub source: String,
    pub imports: Vec<LispImport>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ImportDirective {
    pub line: usize,
    pub path: String,
    pub tag: String,
}

impl LispSource {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, PackageError> {
        if bytes.len() > MAX_BUNDLE {
            return Err(PackageError::TooLarge(MAX_BUNDLE));
        }
        let bytes = bytes.strip_prefix(&[0, 0]).unwrap_or(bytes);
        let mut table = bytes;
        let source = if let Some(text) = terminated(&mut table) {
            text
        } else {
            table = &[];
            bytes
        };
        let source = std::str::from_utf8(source)
            .map_err(|_| PackageError::Lisp("source is not UTF-8"))?
            .to_owned();
        if table.is_empty() {
            return Ok(Self {
                source,
                imports: Vec::new(),
            });
        }
        let (count, rest) = table
            .split_first_chunk()
            .ok_or(PackageError::Lisp("missing import count"))?;
        let count = u16::from_be_bytes(*count) as usize;
        if count > MAX_IMPORTS {
            return Err(PackageError::Lisp("import count exceeds host limit"));
        }
        table = rest;
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let tag = terminated(&mut table)
                .and_then(|tag| std::str::from_utf8(tag).ok())
                .filter(|tag| !tag.is_empty())
                .ok_or(PackageError::Lisp("missing import tag"))?;
            let start =
                take32(&mut table).ok_or(PackageError::Lisp("missing import offset"))? as usize;
            let size =
                take32(&mut table).ok_or(PackageError::Lisp("missing import length"))? as usize;
            let end = start
                .checked_add(size)
                .ok_or(PackageError::Lisp("import length overflow"))?;
            entries.push((tag, start, end));
        }
        let end_of_table = bytes.len() - table.len();
        let mut previous_end = end_of_table;
        let mut imports = Vec::with_capacity(entries.len());
        for (tag, start, end) in entries {
            if start < previous_end || start % 4 != 0 {
                return Err(PackageError::Lisp("invalid import offset or overlap"));
            }
            let data = bytes
                .get(start..end)
                .and_then(|data| data.strip_suffix(&[0]))
                .ok_or(PackageError::Lisp(
                    "import exceeds container or has no terminator",
                ))?;
            imports.push(LispImport {
                tag: tag.to_owned(),
                data: data.to_vec(),
            });
            previous_end = end;
        }
        Ok(Self { source, imports })
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>, PackageError> {
        if self.imports.len() > MAX_IMPORTS {
            return Err(PackageError::Lisp("import count exceeds host limit"));
        }
        if self.source.contains('\0') {
            return Err(PackageError::Lisp("source contains a zero byte"));
        }
        let mut offset = checked_length(self.source.len(), 3)?;
        for import in &self.imports {
            if import.tag.is_empty() || import.tag.contains('\0') {
                return Err(PackageError::Lisp("invalid import tag"));
            }
            offset = checked_length(offset, import.tag.len() + 9)?;
        }

        let mut table = vec![0, 0];
        table.extend_from_slice(self.source.as_bytes());
        table.push(0);
        table.extend((self.imports.len() as u16).to_be_bytes());
        for import in &self.imports {
            offset = offset.next_multiple_of(4);
            let length = import.data.len() + 1;
            let end = checked_length(offset, length)?;
            table.extend_from_slice(import.tag.as_bytes());
            table.push(0);
            table.extend((offset as u32).to_be_bytes());
            table.extend((length as u32).to_be_bytes());
            offset = end;
        }
        for import in &self.imports {
            table.resize((table.len() - 2).next_multiple_of(4) + 2, 0);
            table.extend_from_slice(&import.data);
            table.push(0);
        }
        Ok(table)
    }
}

fn checked_length(offset: usize, length: usize) -> Result<usize, PackageError> {
    let end = offset
        .checked_add(length)
        .filter(|end| *end <= MAX_BUNDLE - 2)
        .ok_or(PackageError::TooLarge(MAX_BUNDLE))?;
    Ok(end)
}

/// Find the top-level import forms recognized by the Tool's line-based packer.
/// Resolution of file or package paths is left to the host.
pub fn source_imports(source: &str) -> Result<Vec<ImportDirective>, PackageError> {
    let mut imports = Vec::new();
    for (index, line) in source.lines().enumerate() {
        let line = line.trim_start();
        let Some(form) = line.strip_prefix('(').map(str::trim_start) else {
            continue;
        };
        let Some(end) = form.find(char::is_whitespace) else {
            continue;
        };
        if !form[..end].eq_ignore_ascii_case("import") {
            continue;
        }
        let error = || PackageError::Import(index + 1);
        let rest = form[end..]
            .trim_start()
            .strip_prefix('"')
            .ok_or_else(error)?;
        let (path, rest) = rest.split_once('"').ok_or_else(error)?;
        let (tag, _) = rest.split_once(')').ok_or_else(error)?;
        let tag = tag
            .split_once(';')
            .map_or(tag, |(tag, _)| tag)
            .trim()
            .trim_start_matches('\'')
            .trim();
        if path.is_empty() || tag.is_empty() || tag.contains(char::is_whitespace) {
            return Err(error());
        }
        imports.push(ImportDirective {
            line: index + 1,
            path: path.into(),
            tag: tag.into(),
        });
    }
    Ok(imports)
}
