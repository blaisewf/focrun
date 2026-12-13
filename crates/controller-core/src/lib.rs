// SPDX-License-Identifier: GPL-3.0-or-later
//! Portable controller protocol primitives, independent of platform and I/O.

#![forbid(unsafe_code)]

pub mod frame;
pub mod version;

pub mod can;
pub mod config;
pub mod control;
pub mod custom_config;
pub mod dbc;
pub mod detection;
pub mod device_code;
pub mod device_files;
pub mod diagnostics;
pub mod firmware;
pub mod firmware_catalog;
pub mod input_mapping;
pub mod legacy_backups;
pub mod lisp;
pub mod log;
pub mod motor_model;
pub mod package;
mod qt_compressed;
pub mod read_command;
pub mod sampled_data;
pub mod setup;
pub mod swd;
pub mod telemetry;
pub mod terminal;
mod wire_float;
