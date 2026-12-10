// SPDX-License-Identifier: GPL-3.0-or-later

use std::collections::BTreeMap;

use controller_core::device_files::{
    valid_path, FILE_LIST, FILE_MKDIR, FILE_READ, FILE_REMOVE, FILE_WRITE, FILE_WRITE_CHUNK_BYTES,
};
use controller_core::frame;

const SESSION_LOG: &[u8] = include_bytes!("../../../resources/simulator/session.csv");
const MAX_STORAGE: usize = 16 * 1024 * 1024;
const MAX_ENTRIES: usize = 256;

#[derive(Debug)]
pub(crate) struct SimDeviceFiles {
    // A directory has no byte content. The root is always present.
    entries: BTreeMap<String, Option<Vec<u8>>>,
    upload: Option<(String, u32)>,
}

impl Default for SimDeviceFiles {
    fn default() -> Self {
        Self {
            entries: BTreeMap::from([
                ("/".into(), None),
                ("/logs".into(), None),
                ("/logs/empty.csv".into(), Some(Vec::new())),
                ("/logs/session.csv".into(), Some(SESSION_LOG.into())),
            ]),
            upload: None,
        }
    }
}

impl SimDeviceFiles {
    pub(crate) fn reply(&mut self, command: u8, body: &[u8]) -> Option<Vec<u8>> {
        let (path, rest) = body.split_at(body.iter().position(|&byte| byte == 0)?);
        let path = std::str::from_utf8(path)
            .ok()
            .filter(|path| valid_path(path))?;
        let rest = &rest[1..];
        let mut reply = vec![command];
        match command {
            FILE_LIST => self.list(path, rest, &mut reply)?,
            FILE_READ => {
                let offset = u32::from_be_bytes(rest.try_into().ok()?);
                reply.extend(offset.to_be_bytes());
                let bytes = self
                    .entries
                    .get(path)
                    .and_then(Option::as_deref)
                    .unwrap_or_default();
                reply.extend((bytes.len() as u32).to_be_bytes());
                reply.extend(
                    bytes
                        .get(offset as usize..)
                        .unwrap_or_default()
                        .iter()
                        .take(400),
                );
            }
            FILE_WRITE => {
                let (offset, rest) = rest
                    .split_first_chunk()
                    .map(|(value, rest)| (u32::from_be_bytes(*value), rest))?;
                let (total, data) = rest
                    .split_first_chunk()
                    .map(|(value, rest)| (u32::from_be_bytes(*value), rest))?;
                reply.extend(offset.to_be_bytes());
                reply.push(u8::from(self.write(path, offset, total, data)));
            }
            FILE_MKDIR if rest.is_empty() => {
                let ok = self.can_create(path);
                if ok {
                    self.entries.insert(path.into(), None);
                }
                reply.push(u8::from(ok));
            }
            FILE_REMOVE if rest.is_empty() => reply.push(u8::from(self.remove(path))),
            _ => return None,
        }
        frame::encode(&reply).ok()
    }

    fn children<'a>(
        &'a self,
        path: &'a str,
    ) -> impl Iterator<Item = (&'a str, &'a Option<Vec<u8>>)> + 'a {
        let prefix = format!("{}/", path.trim_end_matches('/'));
        self.entries
            .range(prefix.clone()..)
            .take_while(move |(key, _)| key.starts_with(&prefix))
            .filter_map(move |(key, data)| {
                let (parent, name) = split_path(key)?;
                (parent == path).then_some((name, data))
            })
    }

    fn list(&self, path: &str, rest: &[u8], reply: &mut Vec<u8>) -> Option<()> {
        let after = std::str::from_utf8(rest.strip_suffix(&[0])?).ok()?;
        // A small page exercises directory pagination even with the demo files alone.
        let mut entries = self.children(path).filter(|(name, _)| *name > after);
        let entry = entries.next();
        reply.push(u8::from(entries.next().is_some()));
        if let Some((name, data)) = entry {
            let directory = data.is_none();
            let size = data.as_ref().map(Vec::len).unwrap_or_else(|| {
                self.children(&format!("{}/{}", path.trim_end_matches('/'), name))
                    .count()
            });
            reply.push(u8::from(directory));
            reply.extend((size as u32).to_be_bytes());
            reply.extend(name.as_bytes());
            reply.push(0);
        }
        Some(())
    }

    fn can_create(&self, path: &str) -> bool {
        split_path(path)
            .is_some_and(|(parent, _)| self.entries.get(parent).is_some_and(Option::is_none))
            && !self.entries.contains_key(path)
            && self.entries.len() < MAX_ENTRIES
    }

    fn write(&mut self, path: &str, offset: u32, total: u32, data: &[u8]) -> bool {
        let Some(end) = offset.checked_add(data.len() as u32) else {
            return false;
        };
        if total as usize > MAX_STORAGE
            || end > total
            || data.len() > FILE_WRITE_CHUNK_BYTES
            || (data.is_empty() && total != 0)
        {
            return false;
        }
        if offset == 0 {
            let previous = match self.entries.get(path) {
                Some(Some(bytes)) => bytes.len(),
                None if self.can_create(path) => 0,
                _ => return false,
            };
            let used: usize = self
                .entries
                .values()
                .filter_map(Option::as_ref)
                .map(Vec::len)
                .sum();
            if used - previous + total as usize > MAX_STORAGE {
                return false;
            }
            self.entries.insert(path.into(), Some(data.to_vec()));
        } else {
            if !self
                .upload
                .as_ref()
                .is_some_and(|(active, size)| active == path && *size == total)
            {
                return false;
            }
            let Some(Some(file)) = self.entries.get_mut(path) else {
                return false;
            };
            if file.len() != offset as usize {
                return false;
            }
            file.extend_from_slice(data);
        }
        self.upload = (end < total).then(|| (path.into(), total));
        true
    }

    fn remove(&mut self, path: &str) -> bool {
        if path == "/" || self.entries.remove(path).is_none() {
            return false;
        }
        let prefix = format!("{path}/");
        self.entries.retain(|name, _| !name.starts_with(&prefix));
        if self
            .upload
            .as_ref()
            .is_some_and(|(active, _)| active == path || active.starts_with(&prefix))
        {
            self.upload = None;
        }
        true
    }
}

fn split_path(path: &str) -> Option<(&str, &str)> {
    let (parent, name) = path.rsplit_once('/')?;
    (!name.is_empty()).then_some((if parent.is_empty() { "/" } else { parent }, name))
}
