// SPDX-License-Identifier: GPL-3.0-or-later
//! Portable controller protocol primitives, independent of platform and I/O.

#![forbid(unsafe_code)]

pub mod frame;
pub mod version;

pub mod can;
pub mod config;
pub mod custom_config;
pub mod device_code;
pub mod device_files;
pub mod diagnostics;
pub mod firmware;
pub mod input_mapping;
pub mod legacy_backups;
pub mod lisp;
pub mod log;
pub mod package;
mod qt_compressed;
pub mod read_command;
pub mod setup;
pub mod telemetry;
mod wire_float;
