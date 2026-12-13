// SPDX-License-Identifier: GPL-3.0-or-later
// VESC hardware-to-firmware target matching for local catalogs and image preflight.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirmwareCatalogEntry {
    pub id: String,
    pub hardware: String,
    pub version: String,
    pub filename: String,
    pub notes: String,
    pub bootloader_required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchConfidence {
    Exact,
    Family,
    Unknown,
    Mismatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirmwareMatchReport {
    pub confidence: MatchConfidence,
    pub connected_hardware: String,
    pub inferred_image_hardware: Option<String>,
    pub message: String,
}

const KNOWN_BOARDS: &[(&str, &str)] = &[
    ("60_mk6", "VESC 6 MkVI (60_mk6)"),
    ("60_mk5", "VESC 6 MkV (60_mk5)"),
    ("60_mk4", "VESC 6 MkIV (60_mk4)"),
    ("60_mk3", "VESC 6 MkIII (60_mk3)"),
    ("60_75", "VESC 6 75V (60_75)"),
    ("60", "VESC 6 (60)"),
    ("75_300_r3", "VESC 75/300 R3"),
    ("75_300_r2", "VESC 75/300 R2"),
    ("75_300", "VESC 75/300"),
    ("75_100", "VESC 75/100"),
    ("100_250", "VESC 100/250"),
    ("410", "VESC 4.10 / 4.12 (410)"),
    ("412", "VESC 4.12"),
    ("little_focer", "Little FOCer"),
    ("thor300", "Thor300"),
    ("stormcore", "Stormcore"),
    ("ubox", "Spintend Ubox"),
    ("makerx", "MakerX"),
    ("vesc_express", "VESC Express (ESP32)"),
    ("bms", "VESC BMS"),
    ("sim-local", "Virtual Controller (SIM-LOCAL)"),
    ("sim-can", "Virtual CAN Controller (SIM-CAN)"),
];

/// Normalize a VESC hardware name or firmware filename token for comparison.
pub fn normalize_hw_token(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let trimmed = lower
        .trim_start_matches("vesc_")
        .trim_start_matches("hw_")
        .trim_end_matches(".bin")
        .trim_end_matches(".hex")
        .trim_end_matches(".staged");
    let mut out = String::with_capacity(trimmed.len());
    let mut prev_sep = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
    }
    out.trim_matches('_').to_owned()
}

/// Infer the target board family from a firmware filename when present.
pub fn infer_target_from_filename(filename: &str) -> Option<String> {
    let norm = normalize_hw_token(filename);
    if norm.is_empty() {
        return None;
    }
    for (token, _) in KNOWN_BOARDS {
        let board_norm = normalize_hw_token(token);
        if norm == board_norm
            || norm.starts_with(&format!("{board_norm}_"))
            || norm.ends_with(&format!("_{board_norm}"))
            || norm.contains(&format!("_{board_norm}_"))
        {
            return Some((*token).to_owned());
        }
    }
    None
}

/// Check whether a firmware filename matches the connected controller's `hardware_name`.
pub fn check_firmware_hardware_match(
    connected_hardware: &str,
    filename: &str,
) -> FirmwareMatchReport {
    let conn_norm = normalize_hw_token(connected_hardware);
    let inferred = infer_target_from_filename(filename);

    let Some(ref target) = inferred else {
        return FirmwareMatchReport {
            confidence: MatchConfidence::Unknown,
            connected_hardware: connected_hardware.to_owned(),
            inferred_image_hardware: None,
            message: format!(
                "Could not infer hardware target from '{filename}'. Confirm it was built for '{connected_hardware}' before flashing."
            ),
        };
    };

    let target_norm = normalize_hw_token(target);
    if conn_norm == target_norm {
        return FirmwareMatchReport {
            confidence: MatchConfidence::Exact,
            connected_hardware: connected_hardware.to_owned(),
            inferred_image_hardware: inferred,
            message: format!("Filename matches connected controller '{connected_hardware}'."),
        };
    }

    if conn_norm.starts_with(&format!("{target_norm}_"))
        || target_norm.starts_with(&format!("{conn_norm}_"))
    {
        let message = format!(
            "Filename '{filename}' matches the '{target}' family of '{connected_hardware}'. Verify exact PCB revision before flashing."
        );
        return FirmwareMatchReport {
            confidence: MatchConfidence::Family,
            connected_hardware: connected_hardware.to_owned(),
            inferred_image_hardware: inferred,
            message,
        };
    }

    let message = format!(
        "Hardware mismatch: '{filename}' appears to target '{target}', but the connected controller reports '{connected_hardware}'."
    );
    FirmwareMatchReport {
        confidence: MatchConfidence::Mismatch,
        connected_hardware: connected_hardware.to_owned(),
        inferred_image_hardware: inferred,
        message,
    }
}

/// Built-in reference catalog of common VESC hardware families and recommended firmware filenames.
pub fn reference_catalog() -> Vec<FirmwareCatalogEntry> {
    KNOWN_BOARDS
        .iter()
        .filter(|(id, _)| !id.starts_with("sim-"))
        .map(|(id, label)| FirmwareCatalogEntry {
            id: (*id).to_owned(),
            hardware: (*label).to_owned(),
            version: "6.06".to_owned(),
            filename: format!("VESC_{id}_default.bin"),
            notes:
                "Standard VESC application binary (select your matching downloaded .bin or .hex)."
                    .to_owned(),
            bootloader_required: true,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_exact_family_and_mismatched_firmware_filenames() {
        let exact = check_firmware_hardware_match("60_mk6", "VESC_60_mk6_default.bin");
        assert_eq!(exact.confidence, MatchConfidence::Exact);

        let family = check_firmware_hardware_match("60_mk6", "VESC_60_default.bin");
        assert_eq!(family.confidence, MatchConfidence::Family);

        let mismatch = check_firmware_hardware_match("60_mk6", "VESC_75_300_default.bin");
        assert_eq!(mismatch.confidence, MatchConfidence::Mismatch);

        let unknown = check_firmware_hardware_match("60_mk6", "custom_build.hex");
        assert_eq!(unknown.confidence, MatchConfidence::Unknown);
    }
}
