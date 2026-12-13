// SPDX-License-Identifier: GPL-3.0-or-later

use super::{values::validate_edit, ConfigError, ConfigKind, Configuration, Schema, Value};
use crate::frame::MAX_PAYLOAD;
use crate::read_command::ReadCommand;
use crate::version::FORWARD_CAN_COMMAND;

pub const SET_MOTOR_CONFIG: u8 = 13;
pub const SET_APPLICATION_CONFIG: u8 = 16;
pub const SET_CUSTOM_CONFIG: u8 = 95;

#[derive(Debug, thiserror::Error)]
pub enum WritePlanError {
    #[error(transparent)]
    Configuration(#[from] ConfigError),
    #[error("custom configuration needs an indexed write plan")]
    Custom,
    #[error("draft contains XML fields that the active schema does not define")]
    UnknownFields,
    #[error("no device values would change at the firmware's wire precision")]
    NoChange,
    #[error("the configuration write exceeds the frame size limit")]
    FrameSize,
    #[error("configuration writes require a single controller address")]
    BroadcastTarget,
    #[error("{0} must be {1} {2}")]
    ContradictoryLimits(&'static str, &'static str, &'static str),
    #[error("the controller configuration changed after it was read; load a new snapshot")]
    StaleBaseline,
    #[error("the controller did not acknowledge the configuration write")]
    MissingAcknowledgement,
    #[error("the controller readback did not match the reviewed configuration")]
    ReadbackMismatch,
}

#[derive(Debug)]
pub struct ConfigWritePlan {
    read: ReadCommand,
    command: u8,
    custom_index: Option<u8>,
    original: Vec<u8>,
    candidate: Vec<u8>,
}

impl ConfigWritePlan {
    pub fn new(
        schema: &Schema,
        kind: ConfigKind,
        original: &[u8],
        draft: &Configuration,
    ) -> Result<Self, WritePlanError> {
        let read = ReadCommand::config(kind, false).ok_or(WritePlanError::Custom)?;
        let command = match kind {
            ConfigKind::Motor => SET_MOTOR_CONFIG,
            ConfigKind::Application => SET_APPLICATION_CONFIG,
            ConfigKind::Custom => return Err(WritePlanError::Custom),
        };
        Self::build(schema, read, command, None, original, draft)
    }

    pub fn new_custom(
        schema: &Schema,
        index: u8,
        original: &[u8],
        draft: &Configuration,
    ) -> Result<Self, WritePlanError> {
        let read = ReadCommand::CustomConfig {
            index,
            defaults: false,
        };
        Self::build(
            schema,
            read,
            SET_CUSTOM_CONFIG,
            Some(index),
            original,
            draft,
        )
    }

    fn build(
        schema: &Schema,
        read: ReadCommand,
        command: u8,
        custom_index: Option<u8>,
        original: &[u8],
        draft: &Configuration,
    ) -> Result<Self, WritePlanError> {
        let baseline = schema.decode_config(original)?;
        if !draft.unrecognized_xml().is_empty() {
            return Err(WritePlanError::UnknownFields);
        }
        validate_changes(schema, &baseline, draft)?;
        let candidate = schema.encode_config_overlay(original, draft)?;
        if candidate == original {
            return Err(WritePlanError::NoChange);
        }
        // A forwarded custom write adds forwarding command, node, write command, and slot index.
        let overhead = 3 + usize::from(custom_index.is_some());
        if candidate.len() > MAX_PAYLOAD - overhead {
            return Err(WritePlanError::FrameSize);
        }
        let on_wire = schema.decode_config(&candidate)?;
        validate_changes(schema, &baseline, &on_wire)?;
        Ok(Self {
            read,
            command,
            custom_index,
            original: original.to_vec(),
            candidate,
        })
    }

    pub fn read_command(&self) -> ReadCommand {
        self.read.clone()
    }

    pub fn write_command_id(&self) -> u8 {
        self.command
    }

    pub fn check_baseline(&self, reply: &[u8]) -> Result<(), WritePlanError> {
        if self.read.reply_body(reply) == Some(&self.original) {
            Ok(())
        } else {
            Err(WritePlanError::StaleBaseline)
        }
    }

    pub fn request(&self, can_id: Option<u8>) -> Result<Vec<u8>, WritePlanError> {
        let mut payload = match can_id {
            None => vec![self.command],
            Some(255) => return Err(WritePlanError::BroadcastTarget),
            Some(target) => vec![FORWARD_CAN_COMMAND, target, self.command],
        };
        if let Some(index) = self.custom_index {
            payload.push(index);
        }
        payload.extend_from_slice(&self.candidate);
        Ok(payload)
    }

    pub fn accepts_acknowledgement(&self, reply: &[u8]) -> bool {
        match self.custom_index {
            None => reply == [self.command],
            Some(_) => reply == [self.command] || reply.first() == Some(&self.command),
        }
    }

    pub fn verify(&self, reply: &[u8]) -> Result<(), WritePlanError> {
        if self.read.reply_body(reply) == Some(&self.candidate) {
            Ok(())
        } else {
            Err(WritePlanError::ReadbackMismatch)
        }
    }

    /// Compare readback against the candidate, identifying fields the controller
    /// clamped (e.g. hardware-enforced current/voltage limits on real STM32 boards).
    /// Returns `Ok(clamped)` if only edited fields differed or bytes matched exactly,
    /// or `Err(ReadbackMismatch)` if an untouched field changed or decoding failed.
    pub fn verify_with_report(
        &self,
        schema: &Schema,
        reply: &[u8],
    ) -> Result<Vec<ClampedField>, WritePlanError> {
        let actual = self
            .read
            .reply_body(reply)
            .ok_or(WritePlanError::ReadbackMismatch)?;
        if actual == self.candidate.as_slice() {
            return Ok(Vec::new());
        }
        let baseline = schema
            .decode_config(&self.original)
            .map_err(|_| WritePlanError::ReadbackMismatch)?;
        let expected = schema
            .decode_config(&self.candidate)
            .map_err(|_| WritePlanError::ReadbackMismatch)?;
        let readback = schema
            .decode_config(actual)
            .map_err(|_| WritePlanError::ReadbackMismatch)?;

        let edited_keys: std::collections::BTreeSet<&str> = baseline
            .diff(&expected, schema)
            .into_iter()
            .map(|c| c.key)
            .collect();

        let mut clamped = Vec::new();
        for diff in expected.diff(&readback, schema) {
            if !edited_keys.contains(diff.key) {
                return Err(WritePlanError::ReadbackMismatch);
            }
            clamped.push(ClampedField {
                key: diff.key.to_owned(),
                expected: diff.before.map(|v| format!("{v:?}")).unwrap_or_default(),
                actual: diff.after.map(|v| format!("{v:?}")).unwrap_or_default(),
            });
        }
        Ok(clamped)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ClampedField {
    pub key: String,
    pub expected: String,
    pub actual: String,
}

fn validate_changes(
    schema: &Schema,
    baseline: &Configuration,
    candidate: &Configuration,
) -> Result<(), WritePlanError> {
    for change in baseline.diff(candidate, schema) {
        let Some(after) = change.after else { continue };
        let parameter = schema
            .parameter(change.key)
            .expect("diff refers to schema parameters");
        validate_edit(parameter, after)?;
    }
    validate_relationships(baseline, candidate)
}

fn validate_relationships(
    before: &Configuration,
    after: &Configuration,
) -> Result<(), WritePlanError> {
    let limits = [
        ("l_current_min", "l_current_max"),
        ("l_in_current_min", "l_in_current_max"),
        ("l_min_erpm", "l_max_erpm"),
        ("l_watt_min", "l_watt_max"),
        ("l_min_duty", "l_max_duty"),
        ("l_min_vin", "l_max_vin"),
        ("l_battery_cut_end", "l_battery_cut_start"),
    ];
    for (low, high) in limits {
        let low_value = after.value(low);
        let high_value = after.value(high);
        if before.value(low) == low_value && before.value(high) == high_value {
            continue;
        }
        if let (Some(Value::Decimal(low_value)), Some(Value::Decimal(high_value))) =
            (low_value, high_value)
        {
            if low_value > high_value {
                return Err(WritePlanError::ContradictoryLimits(
                    low,
                    "less than or equal to",
                    high,
                ));
            }
        }
    }
    Ok(())
}
