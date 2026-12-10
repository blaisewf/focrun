// SPDX-License-Identifier: GPL-3.0-or-later
// Wire behavior based on VESC Tool's ConfigParams and VByteArray formats.
// Copyright 2016–2020 Benjamin Vedder and contributors.

use crate::wire_float::{auto_float_bits, auto_float_value};

use super::{
    parameter_error, ConfigError, Configuration, Parameter, ParameterType, Schema, Transfer, Value,
};

impl Schema {
    pub fn decode_config(&self, mut bytes: &[u8]) -> Result<Configuration, ConfigError> {
        let actual = u32::from_be_bytes(take(&mut bytes, "signature")?);
        let expected = self.signature();
        if expected != actual {
            return Err(ConfigError::Signature { expected, actual });
        }
        let mut config = Configuration::defaults(self);
        for parameter in self.transmitted() {
            let value = decode_value(parameter, &mut bytes)?;
            config.values.insert(parameter.key.clone(), value);
        }
        if !bytes.is_empty() {
            return Err(ConfigError::TrailingBytes(bytes.len()));
        }
        Ok(config)
    }

    pub fn encode_config(&self, config: &Configuration) -> Result<Vec<u8>, ConfigError> {
        let mut bytes = self.signature().to_be_bytes().to_vec();
        for parameter in self.transmitted() {
            let value = config
                .value(&parameter.key)
                .ok_or_else(|| parameter_error(&parameter.key, "missing value"))?;
            encode_value(parameter, value, &mut bytes)?;
        }
        Ok(bytes)
    }

    /// Apply edits to a previously decoded wire snapshot. Unchanged values can
    /// have multiple encodings, so carry their exact original bytes forward.
    pub(super) fn encode_config_overlay(
        &self,
        mut original: &[u8],
        draft: &Configuration,
    ) -> Result<Vec<u8>, ConfigError> {
        let mut bytes = take::<4>(&mut original, "signature")?.to_vec();
        for parameter in self.transmitted() {
            let before = original;
            let previous = decode_value(parameter, &mut original)?;
            let desired = draft
                .value(&parameter.key)
                .ok_or_else(|| parameter_error(&parameter.key, "missing value"))?;
            if &previous == desired {
                bytes.extend_from_slice(&before[..before.len() - original.len()]);
            } else {
                encode_value(parameter, desired, &mut bytes)?;
            }
        }
        Ok(bytes)
    }
}

pub(super) fn encode_value(
    parameter: &Parameter,
    value: &Value,
    bytes: &mut Vec<u8>,
) -> Result<(), ConfigError> {
    let error = || {
        parameter_error(
            &parameter.key,
            "value cannot be encoded with the declared transfer type",
        )
    };
    match (parameter.kind, value) {
        (ParameterType::Decimal, Value::Decimal(value)) => match parameter.transfer {
            Transfer::Fixed16 => {
                let raw = fixed_point(
                    *value,
                    parameter.transfer_scale,
                    i16::MIN.into(),
                    i16::MAX.into(),
                )
                .ok_or_else(error)?;
                bytes.extend((raw as i16).to_be_bytes());
            }
            Transfer::Fixed32 => bytes.extend(
                fixed_point(*value, parameter.transfer_scale, i32::MIN, i32::MAX)
                    .ok_or_else(error)?
                    .to_be_bytes(),
            ),
            Transfer::FloatAuto => {
                bytes.extend(auto_float_bits(*value).ok_or_else(error)?.to_be_bytes())
            }
            _ => return Err(error()),
        },
        (ParameterType::Integer, Value::Integer(value)) => match parameter.transfer {
            Transfer::U8 => {
                // Some legacy XML defaults use -1 for an unsigned Hall sensor sentinel.
                let value = u8::try_from(*value).ok().or_else(|| {
                    (parameter.default == Some(Value::Integer(-1)) && *value == -1)
                        .then_some(u8::MAX)
                });
                bytes.push(value.ok_or_else(error)?);
            }
            Transfer::I8 => bytes.extend(i8::try_from(*value).map_err(|_| error())?.to_be_bytes()),
            Transfer::U16 => {
                bytes.extend(u16::try_from(*value).map_err(|_| error())?.to_be_bytes())
            }
            Transfer::I16 => {
                bytes.extend(i16::try_from(*value).map_err(|_| error())?.to_be_bytes())
            }
            Transfer::U32 => {
                // Qt's XML and editor store this field as a signed 32-bit integer.
                let value = u32::try_from(*value)
                    .or_else(|_| i32::try_from(*value).map(|value| value as u32));
                bytes.extend(value.map_err(|_| error())?.to_be_bytes());
            }
            Transfer::I32 => {
                bytes.extend(i32::try_from(*value).map_err(|_| error())?.to_be_bytes())
            }
            _ => return Err(error()),
        },
        (ParameterType::Text, Value::Text(value)) if !value.contains('\0') => {
            bytes.extend_from_slice(value.as_bytes());
            bytes.push(0);
        }
        (ParameterType::Choice, Value::Choice(value)) => bytes.push(*value as u8),
        (ParameterType::Boolean, Value::Boolean(value)) => bytes.push(u8::from(*value)),
        (ParameterType::Bits, Value::Bits(value)) => bytes.push(*value),
        _ => return Err(error()),
    }
    Ok(())
}

pub(super) fn quantize_value(parameter: &Parameter, value: &Value) -> Result<Value, ConfigError> {
    let mut buffer = Vec::new();
    encode_value(parameter, value, &mut buffer)?;
    decode_value(parameter, &mut buffer.as_slice())
}

fn decode_value(parameter: &Parameter, bytes: &mut &[u8]) -> Result<Value, ConfigError> {
    let key = &parameter.key;
    let value = match parameter.kind {
        ParameterType::Decimal => Value::Decimal(match parameter.transfer {
            Transfer::Fixed16 => {
                f64::from(i16::from_be_bytes(take(bytes, key)?)) / parameter.transfer_scale
            }
            Transfer::Fixed32 => {
                f64::from(i32::from_be_bytes(take(bytes, key)?)) / parameter.transfer_scale
            }
            Transfer::FloatAuto => auto_float_value(u32::from_be_bytes(take(bytes, key)?))
                .ok_or_else(|| parameter_error(key, "non-finite wire float"))?,
            _ => return Err(parameter_error(key, "unsupported decimal transfer type")),
        }),
        ParameterType::Integer => Value::Integer(match parameter.transfer {
            Transfer::U8 => i64::from(u8::from_be_bytes(take(bytes, key)?)),
            Transfer::I8 => i64::from(i8::from_be_bytes(take(bytes, key)?)),
            Transfer::U16 => i64::from(u16::from_be_bytes(take(bytes, key)?)),
            Transfer::I16 => i64::from(i16::from_be_bytes(take(bytes, key)?)),
            Transfer::U32 | Transfer::I32 => i64::from(i32::from_be_bytes(take(bytes, key)?)),
            _ => return Err(parameter_error(key, "unsupported integer transfer type")),
        }),
        ParameterType::Text => {
            let end = bytes
                .iter()
                .position(|byte| *byte == 0)
                .ok_or_else(|| parameter_error(key, "missing wire string terminator"))?;
            let text = std::str::from_utf8(&bytes[..end])
                .map_err(|_| parameter_error(key, "invalid UTF-8 in wire string"))?;
            *bytes = &bytes[end + 1..];
            Value::Text(text.into())
        }
        ParameterType::Choice => Value::Choice(i8::from_be_bytes(take(bytes, key)?)),
        ParameterType::Boolean => match take(bytes, key)? {
            [0] => Value::Boolean(false),
            [1] => Value::Boolean(true),
            _ => return Err(parameter_error(key, "non-canonical wire boolean")),
        },
        ParameterType::Bits => Value::Bits(u8::from_be_bytes(take(bytes, key)?)),
        ParameterType::Help => return Err(parameter_error(key, "help item in wire order")),
    };
    if matches!(value, Value::Decimal(number) if !number.is_finite()) {
        return Err(parameter_error(key, "non-finite decoded decimal"));
    }
    Ok(value)
}

fn take<const N: usize>(bytes: &mut &[u8], key: &str) -> Result<[u8; N], ConfigError> {
    let (value, rest) = bytes
        .split_first_chunk()
        .ok_or_else(|| parameter_error(key, "truncated configuration payload"))?;
    *bytes = rest;
    Ok(*value)
}

fn fixed_point(value: f64, scale: f64, min: i32, max: i32) -> Option<i32> {
    let scaled = value * scale;
    let rounded = if scaled < 0. {
        (scaled - 0.5).ceil()
    } else {
        (scaled + 0.5).floor()
    };
    (f64::from(min)..=f64::from(max))
        .contains(&rounded)
        .then_some(rounded as i32)
}
