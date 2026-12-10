// SPDX-License-Identifier: GPL-3.0-or-later
// Schema semantics based on VESC Tool's ConfigParams and ConfigParam formats.
// Copyright 2016–2020 Benjamin Vedder and contributors.

use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr;

use roxmltree::Node;
use serde::Serialize;

use super::{document, inflate_qt, parameter_error, ConfigError, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum ParameterType {
    Help = 0,
    Decimal = 1,
    Integer = 2,
    Text = 3,
    Choice = 4,
    Boolean = 5,
    Bits = 6,
}

impl ParameterType {
    fn parse(node: Node<'_, '_>, key: &str) -> Result<Self, ConfigError> {
        match number(node, key, "type", 0)? {
            0 => Ok(Self::Help),
            1 => Ok(Self::Decimal),
            2 => Ok(Self::Integer),
            3 => Ok(Self::Text),
            4 => Ok(Self::Choice),
            5 => Ok(Self::Boolean),
            6 => Ok(Self::Bits),
            _ => Err(parameter_error(key, "unknown XML parameter type")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum Transfer {
    Undefined = 0,
    U8 = 1,
    I8 = 2,
    U16 = 3,
    I16 = 4,
    U32 = 5,
    I32 = 6,
    Fixed16 = 7,
    Fixed32 = 8,
    FloatAuto = 9,
}

impl Transfer {
    fn parse(node: Node<'_, '_>, key: &str) -> Result<Self, ConfigError> {
        match number(node, key, "vTx", 0)? {
            0 => Ok(Self::Undefined),
            1 => Ok(Self::U8),
            2 => Ok(Self::I8),
            3 => Ok(Self::U16),
            4 => Ok(Self::I16),
            5 => Ok(Self::U32),
            6 => Ok(Self::I32),
            7 => Ok(Self::Fixed16),
            8 => Ok(Self::Fixed32),
            9 => Ok(Self::FloatAuto),
            _ => Err(parameter_error(key, "unknown XML transfer type")),
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Editor {
    Help,
    Decimal {
        min: f64,
        max: f64,
        step: f64,
        decimals: u8,
    },
    Integer {
        min: i64,
        max: i64,
        step: i64,
    },
    Text {
        max_length: usize,
    },
    Choice,
    Boolean,
    Bits,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Parameter {
    pub key: String,
    pub label: String,
    /// Original rich description. Render as plain text or through a sanitizer.
    pub description: String,
    pub c_define: String,
    pub kind: ParameterType,
    pub default: Option<Value>,
    pub editor: Editor,
    pub options: Vec<String>,
    pub suffix: String,
    pub editor_scale: f64,
    pub percentage: bool,
    pub show_display: bool,
    pub transmittable: bool,
    pub transfer: Transfer,
    pub transfer_scale: f64,
}

impl Parameter {
    fn parse(node: Node<'_, '_>) -> Result<Self, ConfigError> {
        let key = node.tag_name().name();
        let kind = ParameterType::parse(node, key)?;
        let (editor, default) = match kind {
            ParameterType::Help => (Editor::Help, None),
            ParameterType::Decimal => (
                Editor::Decimal {
                    min: decimal(node, key, "minDouble", 0.)?,
                    max: decimal(node, key, "maxDouble", 99.)?,
                    step: decimal(node, key, "stepDouble", 1.)?,
                    decimals: number(node, key, "editorDecimalsDouble", 2)?,
                },
                Some(Value::Decimal(decimal(node, key, "valDouble", 0.)?)),
            ),
            ParameterType::Integer => (
                Editor::Integer {
                    min: number(node, key, "minInt", 0)?,
                    max: number(node, key, "maxInt", 99)?,
                    step: number(node, key, "stepInt", 1)?,
                },
                Some(Value::Integer(number(node, key, "valInt", 0)?)),
            ),
            ParameterType::Text => (
                Editor::Text {
                    max_length: number(node, key, "maxLen", 0)?,
                },
                Some(Value::Text(
                    text(node, "valString").unwrap_or_default().into(),
                )),
            ),
            ParameterType::Choice => (
                Editor::Choice,
                Some(Value::Choice(number(node, key, "valInt", 0)?)),
            ),
            ParameterType::Boolean => (
                Editor::Boolean,
                Some(Value::Boolean(flag(node, key, "valInt", false)?)),
            ),
            ParameterType::Bits => (
                Editor::Bits,
                Some(Value::Bits(number(node, key, "valInt", 0)?)),
            ),
        };
        Ok(Self {
            key: key.into(),
            label: text(node, "longName").unwrap_or("none").into(),
            description: text(node, "description").unwrap_or_default().into(),
            c_define: text(node, "cDefine").unwrap_or_default().into(),
            kind,
            default,
            editor,
            options: elements(node, "enumNames")
                .map(|entry| entry.text().unwrap_or_default().to_owned())
                .collect(),
            suffix: text(node, "suffix").unwrap_or_default().into(),
            editor_scale: decimal(node, key, "editorScale", 1.)?,
            percentage: flag(node, key, "editAsPercentage", false)?,
            show_display: flag(node, key, "showDisplay", false)?,
            transmittable: flag(node, key, "transmittable", true)?,
            transfer: Transfer::parse(node, key)?,
            transfer_scale: decimal(node, key, "vTxDoubleScale", 1.)?,
        })
    }

    fn verify_wire_type(&self) -> Result<(), ConfigError> {
        match (self.kind, self.transfer) {
            (ParameterType::Decimal, Transfer::Fixed16 | Transfer::Fixed32)
                if self.transfer_scale != 0. =>
            {
                Ok(())
            }
            (ParameterType::Decimal, Transfer::FloatAuto)
            | (
                ParameterType::Integer,
                Transfer::U8
                | Transfer::I8
                | Transfer::U16
                | Transfer::I16
                | Transfer::U32
                | Transfer::I32,
            )
            | (
                ParameterType::Text
                | ParameterType::Choice
                | ParameterType::Boolean
                | ParameterType::Bits,
                _,
            ) => Ok(()),
            _ => Err(parameter_error(
                &self.key,
                "unsupported parameter/transfer combination in serialization order",
            )),
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Group {
    pub name: String,
    pub subgroups: Vec<Subgroup>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Subgroup {
    pub name: String,
    pub items: Vec<GroupItem>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum GroupItem {
    Parameter(String),
    Separator(String),
}

#[derive(Debug, Serialize)]
pub struct Schema {
    parameters: Vec<Parameter>,
    groups: Vec<Group>,
    wire_order: Vec<String>,
    signature: u32,
    #[serde(skip)]
    parameter_index: BTreeMap<String, usize>,
}

impl Schema {
    pub fn from_xml(xml: &str) -> Result<Self, ConfigError> {
        let doc = document(xml)?;
        let root = doc.root_element();
        if !root.has_tag_name("ConfigParams") {
            return Err(ConfigError::InvalidRoot {
                expected: "ConfigParams",
                actual: root.tag_name().name().into(),
            });
        }
        let params = child(root, "Params")
            .ok_or_else(|| ConfigError::InvalidXml("missing Params".into()))?;
        let parameters = params
            .children()
            .filter(Node::is_element)
            .map(Parameter::parse)
            .collect::<Result<Vec<_>, _>>()?;
        let mut parameter_index = BTreeMap::new();
        for (index, param) in parameters.iter().enumerate() {
            if parameter_index.insert(param.key.clone(), index).is_some() {
                return Err(parameter_error(&param.key, "duplicate parameter"));
            }
        }
        let mut wire_order = Vec::new();
        let mut seen = BTreeSet::new();
        let mut signature_data = String::new();
        for item in child(root, "SerOrder")
            .into_iter()
            .flat_map(|node| elements(node, "ser"))
        {
            let key = item.text().unwrap_or_default();
            let index = parameter_index
                .get(key)
                .ok_or_else(|| parameter_error(key, "unknown wire parameter"))?;
            if !seen.insert(key) {
                return Err(parameter_error(key, "duplicate wire parameter"));
            }
            let parameter = &parameters[*index];
            parameter.verify_wire_type()?;
            wire_order.push(key.to_owned());
            use std::fmt::Write;
            write!(
                &mut signature_data,
                "{key}{}{}",
                parameter.kind as u8, parameter.transfer as u8
            )
            .unwrap();
            for option in &parameter.options {
                signature_data.push_str(option);
            }
        }
        let groups = child(root, "Grouping")
            .into_iter()
            .flat_map(|grouping| elements(grouping, "group"))
            .map(|group| parse_group(group, &parameter_index))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            parameters,
            groups,
            wire_order,
            signature: crc32c(signature_data.as_bytes()),
            parameter_index,
        })
    }

    /// Device custom schemas use Qt's four-byte length prefix and a zlib stream.
    pub fn from_qt_compressed(bytes: &[u8]) -> Result<Self, ConfigError> {
        let xml = inflate_qt(bytes)?;
        let xml = std::str::from_utf8(&xml)
            .map_err(|_| ConfigError::InvalidXml("schema is not UTF-8".into()))?;
        Self::from_xml(xml)
    }

    pub fn parameter(&self, key: &str) -> Option<&Parameter> {
        self.parameter_index
            .get(key)
            .map(|&index| &self.parameters[index])
    }

    pub fn parameters(&self) -> &[Parameter] {
        &self.parameters
    }
    pub fn groups(&self) -> &[Group] {
        &self.groups
    }
    pub fn wire_order(&self) -> &[String] {
        &self.wire_order
    }
    pub fn signature(&self) -> u32 {
        self.signature
    }

    pub(crate) fn transmitted(&self) -> impl Iterator<Item = &Parameter> {
        self.wire_order
            .iter()
            .map(|key| &self.parameters[self.parameter_index[key]])
    }
}

fn parse_group(group: Node<'_, '_>, index: &BTreeMap<String, usize>) -> Result<Group, ConfigError> {
    let mut subgroups = Vec::new();
    for subgroup in elements(group, "subgroup") {
        let mut items = Vec::new();
        for item in child(subgroup, "subgroupParams")
            .into_iter()
            .flat_map(|node| elements(node, "param"))
        {
            let key = item.text().unwrap_or_default();
            if let Some(label) = key.strip_prefix("::sep::") {
                items.push(GroupItem::Separator(label.into()));
            } else if index.contains_key(key) {
                items.push(GroupItem::Parameter(key.into()));
            } else {
                return Err(parameter_error(key, "unknown grouped parameter"));
            }
        }
        subgroups.push(Subgroup {
            name: text(subgroup, "subgroupName").unwrap_or_default().into(),
            items,
        });
    }
    Ok(Group {
        name: text(group, "groupName").unwrap_or_default().into(),
        subgroups,
    })
}

fn elements<'a, 'input>(
    node: Node<'a, 'input>,
    name: &'static str,
) -> impl Iterator<Item = Node<'a, 'input>> {
    node.children()
        .filter(move |child| child.has_tag_name(name))
}

fn child<'a, 'input>(node: Node<'a, 'input>, name: &'static str) -> Option<Node<'a, 'input>> {
    elements(node, name).next()
}

fn text<'a>(node: Node<'a, '_>, name: &'static str) -> Option<&'a str> {
    child(node, name).map(|child| child.text().unwrap_or_default())
}

fn number<T: FromStr>(
    node: Node<'_, '_>,
    key: &str,
    field: &'static str,
    default: T,
) -> Result<T, ConfigError> {
    match text(node, field) {
        None => Ok(default),
        Some(value) => value
            .trim()
            .parse()
            .map_err(|_| parameter_error(key, field)),
    }
}

fn decimal(
    node: Node<'_, '_>,
    key: &str,
    field: &'static str,
    default: f64,
) -> Result<f64, ConfigError> {
    let value = number(node, key, field, default)?;
    if !value.is_finite() {
        return Err(parameter_error(key, field));
    }
    Ok(value)
}

fn flag(
    node: Node<'_, '_>,
    key: &str,
    field: &'static str,
    default: bool,
) -> Result<bool, ConfigError> {
    Ok(number(node, key, field, i32::from(default))? != 0)
}

fn crc32c(input: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in input {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0x82f6_3b78 * (crc & 1));
        }
    }
    !crc
}
