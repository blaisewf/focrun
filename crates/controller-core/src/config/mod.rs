// SPDX-License-Identifier: GPL-3.0-or-later

//! Versioned configuration metadata and codecs for controller and local files.

mod plan;
mod schema;
mod values;
mod wire;

pub use plan::{
    ConfigWritePlan, WritePlanError, SET_APPLICATION_CONFIG, SET_CUSTOM_CONFIG, SET_MOTOR_CONFIG,
};
pub use schema::{Editor, Group, GroupItem, Parameter, ParameterType, Schema, Subgroup, Transfer};
pub use values::{Change, ConfigKind, Configuration, Value};

use thiserror::Error;

const MAX_XML_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("XML exceeds {MAX_XML_BYTES} bytes")]
    XmlTooLarge,
    #[error("malformed XML: {0}")]
    Xml(#[from] roxmltree::Error),
    #[error("expected XML root {expected}, found {actual}")]
    InvalidRoot {
        expected: &'static str,
        actual: String,
    },
    #[error("invalid configuration XML: {0}")]
    InvalidXml(String),
    #[error("invalid Qt-compressed configuration data")]
    Compression,
    #[error("schema signature {actual:08x} does not match expected {expected:08x}")]
    Signature { expected: u32, actual: u32 },
    #[error("{key}: {reason}")]
    Parameter { key: String, reason: &'static str },
    #[error("trailing bytes in configuration payload: {0}")]
    TrailingBytes(usize),
}

fn document(xml: &str) -> Result<roxmltree::Document<'_>, ConfigError> {
    if xml.len() > MAX_XML_BYTES {
        return Err(ConfigError::XmlTooLarge);
    }
    let options = roxmltree::ParsingOptions {
        nodes_limit: 100_000,
        ..Default::default()
    };
    Ok(roxmltree::Document::parse_with_options(xml, options)?)
}

fn parameter_error(key: &str, reason: &'static str) -> ConfigError {
    ConfigError::Parameter {
        key: key.to_owned(),
        reason,
    }
}

fn inflate_qt(bytes: &[u8]) -> Result<Vec<u8>, ConfigError> {
    crate::qt_compressed::decompress(bytes, MAX_XML_BYTES).map_err(|error| match error {
        crate::qt_compressed::QtCompressionError::TooLarge(_) => ConfigError::XmlTooLarge,
        crate::qt_compressed::QtCompressionError::Invalid => ConfigError::Compression,
    })
}
