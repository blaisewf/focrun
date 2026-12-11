// SPDX-License-Identifier: GPL-3.0-or-later

//! The VESC Tool configurationBackups array in a Qt INI settings export.

use std::collections::{BTreeMap, BTreeSet};

use base64::{engine::general_purpose::STANDARD, Engine};

use crate::config::ConfigKind;

pub const SETTINGS_LIMIT: usize = 64 * 1024 * 1024;
const XML_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LegacyBackupError {
    #[error("settings file exceeds the 64 MiB limit")]
    TooLarge,
    #[error("settings file has no VESC Tool configurationBackups section")]
    Missing,
    #[error("invalid configurationBackups array in the settings file")]
    InvalidArray,
    #[error("invalid {field} in VESC Tool backup {index}")]
    InvalidField { index: usize, field: &'static str },
    #[error("expanded backups exceed the 64 MiB limit")]
    ExpandedLimit,
}

#[derive(Debug)]
pub struct LegacyBackup {
    pub index: usize,
    uuid: String,
    name: String,
    motor: String,
    app: String,
    custom: Option<String>,
}

#[derive(serde::Serialize)]
pub struct LegacyBackupSummary<'a> {
    index: usize,
    uuid: &'a str,
    name: &'a str,
    has_custom: bool,
}

impl LegacyBackup {
    pub fn summary(&self) -> LegacyBackupSummary<'_> {
        LegacyBackupSummary {
            index: self.index,
            uuid: &self.uuid,
            name: &self.name,
            has_custom: self.custom.is_some(),
        }
    }

    pub fn xml(&self, kind: ConfigKind) -> Option<&str> {
        match kind {
            ConfigKind::Motor => Some(&self.motor),
            ConfigKind::Application => Some(&self.app),
            ConfigKind::Custom => self.custom.as_deref(),
        }
    }
}

pub fn read_settings(text: &str) -> Result<Vec<LegacyBackup>, LegacyBackupError> {
    use LegacyBackupError::{ExpandedLimit, InvalidArray, InvalidField, Missing, TooLarge};

    if text.len() > SETTINGS_LIMIT {
        return Err(TooLarge);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut items = BTreeMap::<usize, BTreeMap<&str, &str>>::new();
    let mut size = None;
    let mut found = false;
    let mut in_backups = false;
    for line in text.lines().map(str::trim_ascii) {
        if line.starts_with('[') {
            in_backups = line == "[configurationBackups]";
            found |= in_backups;
        } else if in_backups && !line.is_empty() && !line.starts_with([';', '#']) {
            let (key, value) = line.split_once('=').ok_or(InvalidArray)?;
            if key.trim() == "size" {
                if size.is_some() {
                    return Err(InvalidArray);
                }
                size = Some(value.trim().parse::<usize>().map_err(|_| InvalidArray)?);
                continue;
            }
            let (index, field) = key.trim().split_once('\\').ok_or(InvalidArray)?;
            let index = index.parse::<usize>().map_err(|_| InvalidArray)?;
            if index == 0 {
                return Err(InvalidArray);
            }
            if matches!(field, "uuid" | "name" | "mcconf" | "appconf" | "customconf")
                && items
                    .entry(index)
                    .or_default()
                    .insert(field, value)
                    .is_some()
            {
                return Err(InvalidArray);
            }
        }
    }
    if !found {
        return Err(Missing);
    }
    if size != Some(items.len()) || items.keys().copied().ne(1..=items.len()) {
        return Err(InvalidArray);
    }

    let mut backups = Vec::with_capacity(items.len());
    let mut seen_uuids = BTreeSet::new();
    let mut expanded = 0;
    let mut buffer = vec![0; XML_LIMIT];
    for (index, row) in items {
        let value = |field: &'static str| {
            parse_ini_string(row.get(field).copied().unwrap_or_default())
                .ok_or(InvalidField { index, field })
        };
        let uuid = value("uuid")?;
        let canonical = uuid
            .split_whitespace()
            .collect::<String>()
            .to_ascii_uppercase();
        if !row.contains_key("uuid")
            || (!canonical.is_empty() && canonical.len() != 24)
            || !canonical.bytes().all(|byte| byte.is_ascii_hexdigit())
            || !seen_uuids.insert(canonical)
        {
            return Err(InvalidField {
                index,
                field: "uuid",
            });
        }
        let mut xml = |field, optional| -> Result<Option<String>, LegacyBackupError> {
            let encoded = value(field)?;
            if encoded.is_empty() && optional {
                return Ok(None);
            }
            let invalid = || InvalidField { index, field };
            let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
            let len = lzo::decompress_into(&bytes, &mut buffer).map_err(|_| invalid())?;
            expanded += len;
            if expanded > SETTINGS_LIMIT {
                return Err(ExpandedLimit);
            }
            let xml = std::str::from_utf8(&buffer[..len]).map_err(|_| invalid())?;
            let document = roxmltree::Document::parse(xml).map_err(|_| invalid())?;
            if !document.root_element().has_tag_name(field) {
                return Err(invalid());
            }
            Ok(Some(xml.to_owned()))
        };
        backups.push(LegacyBackup {
            index,
            uuid,
            name: value("name")?,
            motor: xml("mcconf", false)?.ok_or(InvalidField {
                index,
                field: "mcconf",
            })?,
            app: xml("appconf", false)?.ok_or(InvalidField {
                index,
                field: "appconf",
            })?,
            custom: xml("customconf", true)?,
        });
    }
    Ok(backups)
}

// Qt writes a QString as a single optionally quoted value. Escaped text can
// contain UTF-16 code units even when the rest of the settings file is UTF-8.
fn parse_ini_string(raw: &str) -> Option<String> {
    let raw = raw.trim_ascii();
    let quoted = raw.starts_with('"');
    let raw = if quoted {
        raw.strip_prefix('"')?.strip_suffix('"')?
    } else {
        raw
    };
    if !raw.contains(['\\', '"', ',']) {
        return Some(
            raw.strip_prefix("@@")
                .map_or_else(|| raw.to_owned(), |body| format!("@{body}")),
        );
    }
    let mut result = Vec::with_capacity(raw.len());
    let mut input = raw.encode_utf16().peekable();
    while let Some(unit) = input.next() {
        if unit == u16::from(b'"') || (!quoted && unit == u16::from(b',')) {
            return None;
        }
        if unit != u16::from(b'\\') {
            result.push(unit);
            continue;
        }
        let escape = u8::try_from(input.next()?).ok()?;
        result.push(match escape {
            b'x' => {
                let mut value = 0u16;
                input
                    .peek()
                    .and_then(|next| char::from_u32(u32::from(*next)))?
                    .to_digit(16)?;
                while let Some(digit) = input
                    .peek()
                    .and_then(|next| char::from_u32(u32::from(*next)))
                    .and_then(|next| next.to_digit(16))
                {
                    value = value.checked_mul(16)?.checked_add(digit as u16)?;
                    input.next();
                }
                value
            }
            b'0' => 0,
            b'a' => 7,
            b'b' => 8,
            b't' => 9,
            b'n' => 10,
            b'v' => 11,
            b'f' => 12,
            b'r' => 13,
            b'\\' | b'"' | b'\'' | b'?' => u16::from(escape),
            _ => return None,
        });
    }
    let name = String::from_utf16(&result).ok()?;
    Some(if name.starts_with("@@") {
        name[1..].to_owned()
    } else {
        name
    })
}
