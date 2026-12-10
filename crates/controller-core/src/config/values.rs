// SPDX-License-Identifier: GPL-3.0-or-later

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use serde::{Deserialize, Serialize};

use super::{document, parameter_error, ConfigError, Editor, Parameter, ParameterType, Schema};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum Value {
    Decimal(f64),
    Integer(i64),
    Text(String),
    Choice(i8),
    Boolean(bool),
    Bits(u8),
}

impl Value {
    pub fn from_text(kind: ParameterType, text: &str) -> Option<Self> {
        let token = text.trim();
        match kind {
            ParameterType::Help => None,
            ParameterType::Decimal => Some(Self::Decimal(
                token.parse::<f64>().ok().filter(|v| v.is_finite())?,
            )),
            ParameterType::Integer => Some(Self::Integer(token.parse().ok()?)),
            ParameterType::Text => Some(Self::Text(text.into())),
            ParameterType::Choice => Some(Self::Choice(token.parse().ok()?)),
            ParameterType::Boolean => match token {
                "0" | "false" => Some(Self::Boolean(false)),
                "1" | "true" => Some(Self::Boolean(true)),
                _ => None,
            },
            ParameterType::Bits => Some(Self::Bits(
                token
                    .parse::<u8>()
                    .or_else(|_| token.parse::<i8>().map(|v| v as u8))
                    .ok()?,
            )),
        }
    }

    fn xml_text(&self) -> String {
        match self {
            Self::Decimal(value) => value.to_string(),
            Self::Integer(value) => value.to_string(),
            Self::Text(value) => value.clone(),
            Self::Choice(value) => value.to_string(),
            Self::Boolean(value) => u8::from(*value).to_string(),
            Self::Bits(value) => value.to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigKind {
    Motor,
    Application,
    Custom,
}

impl ConfigKind {
    pub fn xml_root(self) -> &'static str {
        match self {
            Self::Motor => "MCConfiguration",
            Self::Application => "APPConfiguration",
            Self::Custom => "CustomConfiguration",
        }
    }

    fn backup_root(self) -> &'static str {
        match self {
            Self::Motor => "mcconf",
            Self::Application => "appconf",
            Self::Custom => "customconf",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Configuration {
    pub(crate) values: BTreeMap<String, Value>,
    file_version: Option<i32>,
    unrecognized_xml: BTreeMap<String, String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Change<'a> {
    pub key: &'a str,
    pub before: Option<&'a Value>,
    pub after: Option<&'a Value>,
}

impl Configuration {
    pub fn defaults(schema: &Schema) -> Self {
        let values = schema
            .parameters()
            .iter()
            .filter_map(|parameter| Some((parameter.key.clone(), parameter.default.clone()?)))
            .collect();
        Self {
            values,
            file_version: None,
            unrecognized_xml: BTreeMap::new(),
        }
    }

    pub fn value(&self, key: &str) -> Option<&Value> {
        self.values.get(key)
    }

    pub fn unrecognized_xml(&self) -> &BTreeMap<String, String> {
        &self.unrecognized_xml
    }

    pub fn set(&mut self, schema: &Schema, key: &str, value: Value) -> Result<(), ConfigError> {
        let parameter = schema
            .parameter(key)
            .ok_or_else(|| parameter_error(key, "unknown parameter"))?;
        validate_edit(parameter, &value)?;
        if schema.wire_order().iter().any(|entry| entry == key) {
            let mut scratch = Vec::new();
            super::wire::encode_value(parameter, &value, &mut scratch)?;
        }
        self.values.insert(key.to_owned(), value);
        Ok(())
    }

    pub(crate) fn set_transmitted(
        &mut self,
        schema: &Schema,
        key: &str,
        value: Value,
    ) -> Result<Value, ConfigError> {
        let parameter = schema
            .transmitted()
            .find(|parameter| parameter.key == key)
            .ok_or_else(|| parameter_error(key, "this firmware does not transmit the parameter"))?;
        validate_edit(parameter, &value)?;
        let value = super::wire::quantize_value(parameter, &value)?;
        validate_edit(parameter, &value)?;
        self.values.insert(key.to_owned(), value.clone());
        Ok(value)
    }

    /// Import XML as an overlay so missing keys preserve the original snapshot.
    /// Retain unrecognized simple fields for later export.
    pub fn overlay_xml(
        &self,
        schema: &Schema,
        kind: ConfigKind,
        xml: &str,
    ) -> Result<Self, ConfigError> {
        let doc = document(xml)?;
        let root = doc.root_element();
        let expected = kind.xml_root();
        if !root.has_tag_name(expected) && !root.has_tag_name(kind.backup_root()) {
            return Err(ConfigError::InvalidRoot {
                expected,
                actual: root.tag_name().name().into(),
            });
        }
        let mut seen = BTreeSet::new();
        let mut result = self.clone();
        result.file_version = None;
        for field in root.children().filter(roxmltree::Node::is_element) {
            let key = field.tag_name().name();
            if !seen.insert(key)
                || field.tag_name().namespace().is_some()
                || field.attributes().len() != 0
                || field.children().any(|node| node.is_element())
            {
                return Err(parameter_error(key, "duplicate or unsupported XML field"));
            }
            let text: String = field
                .children()
                .filter(roxmltree::Node::is_text)
                .filter_map(|node| node.text())
                .collect();
            if key == "ConfigVersion" {
                result.file_version = Some(
                    text.trim()
                        .parse()
                        .map_err(|_| parameter_error(key, "invalid config version"))?,
                );
            } else if let Some(parameter) = schema.parameter(key) {
                let value = Value::from_text(parameter.kind, &text)
                    .ok_or_else(|| parameter_error(key, "value does not match schema type"))?;
                result.values.insert(key.into(), value);
                result.unrecognized_xml.remove(key);
            } else {
                result.unrecognized_xml.insert(key.into(), text);
            }
        }
        Ok(result)
    }

    pub fn to_xml(&self, schema: &Schema, kind: ConfigKind) -> String {
        let root = kind.xml_root();
        let version = self.file_version.unwrap_or(4);
        let mut result = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<{root}>\n    <ConfigVersion>{version}</ConfigVersion>\n");
        for parameter in schema.parameters() {
            if let Some(value) = self.value(&parameter.key) {
                xml_field(&mut result, &parameter.key, &value.xml_text());
            }
        }
        for (key, value) in &self.unrecognized_xml {
            xml_field(&mut result, key, value);
        }
        writeln!(&mut result, "</{root}>").unwrap();
        result
    }

    pub fn diff<'a>(&'a self, after: &'a Self, schema: &'a Schema) -> Vec<Change<'a>> {
        schema
            .parameters()
            .iter()
            .filter_map(|parameter| {
                let before = self.value(&parameter.key);
                let after = after.value(&parameter.key);
                (before != after).then_some(Change {
                    key: &parameter.key,
                    before,
                    after,
                })
            })
            .collect()
    }
}

pub(super) fn validate_edit(parameter: &Parameter, value: &Value) -> Result<(), ConfigError> {
    let in_range = match (&parameter.editor, value) {
        (Editor::Decimal { min, max, .. }, Value::Decimal(value)) => (*min..=*max).contains(value),
        (Editor::Integer { min, max, .. }, Value::Integer(value)) => (*min..=*max).contains(value),
        (Editor::Text { max_length }, Value::Text(value)) => {
            (*max_length == 0 || value.encode_utf16().count() <= *max_length)
                && value.chars().all(xml_character)
        }
        (Editor::Choice, Value::Choice(value)) => {
            *value >= 0 && (*value as usize) < parameter.options.len()
        }
        (Editor::Boolean, Value::Boolean(_)) | (Editor::Bits, Value::Bits(_)) => true,
        _ => false,
    };
    if !in_range {
        return Err(parameter_error(
            &parameter.key,
            "value is outside the editor's range or has the wrong type",
        ));
    }
    Ok(())
}

fn xml_character(character: char) -> bool {
    matches!(character, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')
}

fn xml_field(output: &mut String, key: &str, value: &str) {
    write!(output, "    <{key}>").unwrap();
    for character in value.chars() {
        match character {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '\r' => output.push_str("&#13;"),
            _ => output.push(character),
        }
    }
    writeln!(output, "</{key}>").unwrap();
}
