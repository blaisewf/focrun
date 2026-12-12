// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, UdpSocket};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use controller_core::config::{ConfigKind, Configuration, Schema};
use controller_core::custom_config::CustomSchemaDownload;
use controller_core::dbc::DbcDatabase;
use controller_core::device_code::{
    decode_qml_source, parse_lisp_print, parse_lisp_stats, CodeRead, QmlSlot,
};
use controller_core::diagnostics::{DiagnosticKind, DiagnosticSnapshot};
use controller_core::firmware::{HexImage, StagedApplication};
use controller_core::legacy_backups::{self, SETTINGS_LIMIT};
use controller_core::read_command::ReadCommand;
use controller_core::setup::{CellCutoff, Gearing, SetupInput};
use controller_core::telemetry::MotorTelemetry;
use controller_core::terminal::parse_print;
use controller_core::version::FirmwareVersion;
use controller_host::{query_tcp, query_udp};
use virtual_controller::VirtualController;
mod device_files;
mod packages;
use packages::{build_package, create_output, pack_lisp, package_info};

const DEFAULT_PORT: u16 = 65102;
const TIMEOUT: Duration = Duration::from_secs(3);
const HELP: &str = "Usage:
  controller-cli simulate [PORT]
  controller-cli simulate-udp [PORT]
  controller-cli firmware-version ADDRESS:PORT [--can NODE] [--json]
  controller-cli firmware-version-udp ADDRESS:PORT [--can NODE] [--json]
  controller-cli serial-ports
  controller-cli firmware-version-serial DEVICE [--baud RATE] [--can NODE] [--json]
  controller-cli read-config ADDRESS:PORT <motor|app> SCHEMA [--can NODE]
  controller-cli read-custom-config ADDRESS:PORT SLOT [--can NODE]
  controller-cli config-diff <motor|app|custom> SCHEMA BEFORE.xml AFTER.xml
  controller-cli legacy-backups SETTINGS [--extract INDEX <motor|app|custom>]
  controller-cli telemetry ADDRESS:PORT [--can NODE]
  controller-cli telemetry-serial DEVICE [--baud RATE] [--can NODE]
  controller-cli diagnostics ADDRESS:PORT <bms|imu|stats|gnss|ppm|adc|nunchuk> [--can NODE]
  controller-cli sd-list ADDRESS:PORT DEVICE-DIRECTORY [--can NODE]
  controller-cli sd-download ADDRESS:PORT DEVICE-FILE OUTPUT [--can NODE]
  controller-cli can-version INTERFACE NODE [--json]
  controller-cli can-scan ADDRESS:PORT
  controller-cli battery-cutoff SERIES_CELLS [START_V_PER_CELL END_V_PER_CELL]
  controller-cli drivetrain MOTOR_POLES DIAMETER_MM ERPM [MOTOR_TEETH WHEEL_TEETH]
  controller-cli drivetrain MOTOR_POLES DIAMETER_MM ERPM --ratio RATIO
  controller-cli pack-firmware INPUT OUTPUT
  controller-cli simulate-update INPUT [--can 7]
  controller-cli pack-lisp SOURCE OUTPUT
  controller-cli read-lisp ADDRESS:PORT OUTPUT [--can NODE]
  controller-cli lisp-stats ADDRESS:PORT [--can NODE]
  controller-cli lisp-repl ADDRESS:PORT EXPRESSION [--can NODE]
  controller-cli terminal ADDRESS:PORT COMMAND [--can NODE]
  controller-cli dbc-decode DBC_FILE CAN_ID HEX_BYTES [--extended]
  controller-cli read-qml ADDRESS:PORT <hardware|application> OUTPUT [--can NODE]
  controller-cli package-info PACKAGE
  controller-cli build-package DESCRIPTOR OUTPUT
  controller-cli --version

simulate          Run a TCP virtual controller on loopback with CAN node 7.
simulate-udp      Run the virtual controller on a loopback UDP socket.
firmware-version  Query a controller over TCP. NODE selects CAN forwarding.
firmware-version-udp  Query a controller over UDP.
serial-ports        List native serial ports as JSON on Linux, macOS and Windows.
firmware-version-serial  Query firmware identity over serial. Default baud rate is 115200.
read-config       Export live configuration to XML on stdout using SCHEMA (.xml or .qz).
read-custom-config  Read a zero-based custom schema slot and export its values.
config-diff       Compare two fully materialized configuration XML files and emit JSON.
legacy-backups    List VESC Tool INI backups as JSON or extract a numbered entry's XML.
telemetry         Emit a single motor telemetry sample as JSON.
telemetry-serial  Emit the same motor telemetry JSON over native serial.
diagnostics       Emit a battery, IMU, ride, location or control input snapshot as JSON.
sd-list           List an absolute device SD directory as JSON.
sd-download       Save up to 64 MiB from the device SD card to a new local file.
can-version       Query firmware identity over Linux SocketCAN.
can-scan          Ask the TCP-connected controller to discover CAN nodes and emit JSON.
battery-cutoff    Calculate pack cutoff voltages as JSON using the VESC preset or custom values.
drivetrain        Calculate shaft RPM, wheel RPM and speed as JSON. Defaults to direct drive.
pack-firmware     Build a staged application file from BIN, Intel HEX or a staged image.
simulate-update   Verify an image in a virtual bootloader.
pack-lisp         Bundle a LispBM source file and its imports.
read-lisp         Back up stored LispBM code and imports to a new local file.
read-qml          Export a controller's advertised QML interface as source.
package-info      Inspect a .vescpkg archive as JSON.
build-package     Build a package from a QML descriptor using the Qt evaluator.
";

type CommandResult = Result<(), Box<dyn std::error::Error>>;

fn simulate(port: u16) -> CommandResult {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
    let mut controller = VirtualController::demo()?;
    println!("Virtual controller listening on {}", listener.local_addr()?);
    io::stdout().flush()?;
    for stream in listener.incoming() {
        let mut stream = stream?;
        stream.set_read_timeout(Some(TIMEOUT))?;
        stream.set_write_timeout(Some(TIMEOUT))?;
        if let Err(error) = controller.serve(&mut stream) {
            eprintln!("Virtual controller connection ended with {error}");
        }
    }
    Ok(())
}

fn simulate_udp(port: u16) -> CommandResult {
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, port))?;
    let mut controller = VirtualController::demo()?;
    println!(
        "Virtual UDP controller listening on {}",
        socket.local_addr()?
    );
    io::stdout().flush()?;
    let mut buffer = vec![0; 65_535];
    let mut device = None;
    loop {
        let (size, peer) = socket.recv_from(&mut buffer)?;
        if device != Some(peer) {
            controller.reset_receiver();
            device = Some(peer);
        }
        let mut result = Ok(0);
        controller.receive(&buffer[..size], |reply| {
            if result.is_ok() {
                result = socket.send_to(reply, peer);
            }
        });
        if let Err(error) = result {
            eprintln!("Virtual UDP reply failed: {error}");
        }
    }
}

fn print_firmware_version(reply: &[u8], json: bool) -> CommandResult {
    let version = FirmwareVersion::parse(reply)?;
    if json {
        return print_json(&version);
    }
    println!("Firmware {}.{:02}", version.major, version.minor);
    println!("Hardware {:?}", version.hardware_name);
    if let Some(uuid) = version.uuid {
        let uuid: String = uuid.iter().map(|byte| format!("{byte:02x}")).collect();
        println!("UUID {uuid}");
    }
    if let Some(name) = version.firmware_name.filter(|name| !name.is_empty()) {
        println!("Build {name:?}");
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn can_version(interface: &str, node: u8, json: bool) -> CommandResult {
    let reply =
        controller_host::can::query_socketcan(interface, node, ReadCommand::FirmwareVersion)?;
    print_firmware_version(&reply, json)
}

#[cfg(not(target_os = "linux"))]
fn can_version(_: &str, _: u8, _: bool) -> CommandResult {
    Err("SocketCAN requires Linux".into())
}

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn serial_ports() -> CommandResult {
    let ports: Vec<_> = controller_host::serial::ports()?
        .into_iter()
        .map(|(path, label)| serde_json::json!({ "path": path, "label": label }))
        .collect();
    print_json(&ports)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn serial_ports() -> CommandResult {
    Err("native serial requires Linux, macOS or Windows".into())
}

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn query_serial(device: &str, options: SerialOptions, command: ReadCommand) -> io::Result<Vec<u8>> {
    controller_host::serial::SerialLink::open(device, options.baud)?.read(command, options.can_id)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn query_serial(_: &str, _: SerialOptions, _: ReadCommand) -> io::Result<Vec<u8>> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "native serial requires Linux, macOS or Windows",
    ))
}

fn read_config(
    address: SocketAddr,
    can_id: Option<u8>,
    kind: ConfigKind,
    path: &Path,
) -> CommandResult {
    let schema = read_local_schema(path)?;
    let command = ReadCommand::config(kind, false).ok_or("expected motor or app configuration")?;
    let reply = query_tcp(address, command.clone(), can_id)?;
    let body = command
        .reply_body(&reply)
        .ok_or("controller returned an unexpected command")?;
    let config = schema.decode_config(body)?;
    io::stdout()
        .lock()
        .write_all(config.to_xml(&schema, kind).as_bytes())?;
    Ok(())
}

fn read_local_schema(path: &Path) -> Result<Schema, Box<dyn std::error::Error>> {
    if path.extension().is_some_and(|ext| ext == "qz") {
        Ok(Schema::from_qt_compressed(&std::fs::read(path)?)?)
    } else {
        Ok(Schema::from_xml(&std::fs::read_to_string(path)?)?)
    }
}

fn config_diff(kind: ConfigKind, schema: &Path, before: &Path, after: &Path) -> CommandResult {
    let schema = read_local_schema(schema)?;
    let defaults = Configuration::defaults(&schema);
    let before = defaults.overlay_xml(&schema, kind, &std::fs::read_to_string(before)?)?;
    let after = defaults.overlay_xml(&schema, kind, &std::fs::read_to_string(after)?)?;
    let before_other = before.unrecognized_xml();
    let after_other = after.unrecognized_xml();
    let other_fields: std::collections::BTreeSet<_> =
        before_other.keys().chain(after_other.keys()).collect();
    let xml_changes: Vec<_> = other_fields
        .into_iter()
        .filter_map(|key| {
            let before = before_other.get(key);
            let after = after_other.get(key);
            (before != after)
                .then(|| serde_json::json!({ "key": key, "before": before, "after": after }))
        })
        .collect();
    print_json(&serde_json::json!({
        "kind": kind,
        "schema_signature": schema.signature(),
        "changes": before.diff(&after, &schema),
        "unknown_xml_changes": xml_changes,
    }))
}

fn legacy_backups(path: &Path, extract: Option<(usize, ConfigKind)>) -> CommandResult {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(SETTINGS_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > SETTINGS_LIMIT {
        return Err(legacy_backups::LegacyBackupError::TooLarge.into());
    }
    let backups = legacy_backups::read_settings(std::str::from_utf8(&bytes)?)?;
    if let Some((index, kind)) = extract {
        let backup = backups
            .iter()
            .find(|backup| backup.index == index)
            .ok_or("backup index is out of range")?;
        let xml = backup
            .xml(kind)
            .ok_or("the backup has no custom configuration")?;
        io::stdout().lock().write_all(xml.as_bytes())?;
        return Ok(());
    }
    let entries: Vec<_> = backups
        .iter()
        .map(legacy_backups::LegacyBackup::summary)
        .collect();
    print_json(&entries)
}

fn read_custom_config(address: SocketAddr, can_id: Option<u8>, index: u8) -> CommandResult {
    let identity = query_tcp(address, ReadCommand::FirmwareVersion, can_id)?;
    let firmware = FirmwareVersion::parse(&identity)?;
    if index >= firmware.custom_configs.unwrap_or(0) {
        return Err("controller does not advertise that custom configuration slot".into());
    }
    let mut download = CustomSchemaDownload::new(index);
    while let Some(request) = download.next_request() {
        let reply = query_tcp(address, request, can_id)?;
        download.accept(&reply)?;
    }
    let schema = Schema::from_qt_compressed(&download.finish()?)?;
    let request = ReadCommand::CustomConfig {
        index,
        defaults: false,
    };
    let reply = query_tcp(address, request.clone(), can_id)?;
    let body = request
        .reply_body(&reply)
        .ok_or("controller returned an unexpected custom slot")?;
    let config = schema.decode_config(body)?;
    io::stdout()
        .lock()
        .write_all(config.to_xml(&schema, ConfigKind::Custom).as_bytes())?;
    Ok(())
}

fn telemetry(address: SocketAddr, can_id: Option<u8>) -> CommandResult {
    let reply = query_tcp(address, ReadCommand::MotorTelemetry, can_id)?;
    print_json(&MotorTelemetry::parse(&reply)?)
}

fn read_lisp(address: SocketAddr, can_id: Option<u8>, output: &Path) -> CommandResult {
    let identity = query_tcp(address, ReadCommand::FirmwareVersion, can_id)?;
    if FirmwareVersion::parse(&identity)?.major < 6 {
        return Err("LispBM reads require firmware 6.00 or later".into());
    }
    let bytes = read_code_bytes(address, can_id, CodeRead::default())?;
    if bytes.is_empty() {
        return Err("the controller has no stored LispBM program".into());
    }
    create_output(output, &bytes)?;
    Ok(())
}

fn read_qml(
    address: SocketAddr,
    can_id: Option<u8>,
    slot: QmlSlot,
    output: &Path,
) -> CommandResult {
    let identity = query_tcp(address, ReadCommand::FirmwareVersion, can_id)?;
    if slot.advertised_mode(FirmwareVersion::parse(&identity)?.qml_modes) == 0 {
        return Err("the controller does not advertise that QML slot".into());
    }
    let bytes = read_code_bytes(address, can_id, CodeRead::qml(slot))?;
    if bytes.is_empty() {
        return Err("the selected QML slot is empty".into());
    }
    let source = decode_qml_source(&bytes)?;
    create_output(output, source.as_bytes())?;
    Ok(())
}

fn read_code_bytes(
    address: SocketAddr,
    can_id: Option<u8>,
    mut read: CodeRead,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    while let Some(command) = read.next_request() {
        let reply = query_tcp(address, command, can_id)?;
        bytes.extend(read.accept(&reply)?);
    }
    Ok(bytes)
}

fn diagnostics(address: SocketAddr, can_id: Option<u8>, kind: DiagnosticKind) -> CommandResult {
    let reply = query_tcp(address, ReadCommand::Diagnostics(kind), can_id)?;
    print_json(&DiagnosticSnapshot::parse(&reply)?)
}

fn print_json(value: &impl serde::Serialize) -> CommandResult {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, value)?;
    writeln!(output)?;
    Ok(())
}

fn battery_calculation(cells: &str, thresholds: &[&str]) -> CommandResult {
    let per_cell = match thresholds {
        [] => None,
        [start, end] => Some(CellCutoff {
            start_v: start.parse()?,
            end_v: end.parse()?,
        }),
        _ => return Err("supply both per-cell cutoff voltages or leave both blank".into()),
    };
    print_json(
        &SetupInput::Battery {
            series_cells: cells.parse()?,
            per_cell,
        }
        .calculate()?,
    )
}

fn drivetrain_calculation(
    poles: &str,
    diameter: &str,
    erpm: &str,
    gears: &[&str],
) -> CommandResult {
    let gearing = match gears {
        [] => Gearing::Direct,
        ["--ratio", ratio] => Gearing::Ratio {
            motor_per_wheel: ratio.parse()?,
        },
        [motor, wheel] => Gearing::Teeth {
            motor: motor.parse()?,
            wheel: wheel.parse()?,
        },
        _ => {
            return Err(
                "supply both tooth counts, a gear ratio, or neither for direct drive".into(),
            )
        }
    };
    print_json(
        &SetupInput::Drivetrain {
            motor_poles: poles.parse()?,
            wheel_diameter_mm: diameter.parse()?,
            electrical_rpm: erpm.parse()?,
            gearing,
        }
        .calculate()?,
    )
}

fn read_firmware(input: &Path) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let bytes = std::fs::read(input)?;
    if input
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("hex"))
    {
        return Ok(HexImage::parse(std::str::from_utf8(&bytes)?)?.flatten()?.1);
    }
    let named_staged = input
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().ends_with(".staged.bin"));
    let has_header = bytes
        .split_first_chunk::<6>()
        .is_some_and(|(header, payload)| {
            let [kind, hi, mid, lo, _, _] = *header;
            matches!(kind, 0 | 0xcc)
                && u32::from_be_bytes([0, hi, mid, lo]) as usize == payload.len()
        });
    if named_staged || has_header {
        return Ok(StagedApplication::parse(&bytes)?.unpack()?);
    }
    Ok(bytes)
}

fn pack_firmware(input: &Path, output: &Path) -> CommandResult {
    let envelope = StagedApplication::pack(&read_firmware(input)?)?.to_bytes();
    create_output(output, &envelope)?;
    Ok(())
}

fn simulate_firmware(input: &Path, target: Option<u8>) -> CommandResult {
    let image = read_firmware(input)?;
    let result = virtual_controller::simulate_update(&image, target)?;
    println!(
        "Verified {} image bytes in the virtual bootloader",
        result.verified_bytes
    );
    println!(
        "{} staged bytes, {} write requests",
        result.staging_bytes, result.chunk_requests
    );
    Ok(())
}

fn parse_target(address: &str, flags: &[&str]) -> Result<(SocketAddr, Option<u8>), &'static str> {
    let address = address
        .parse()
        .map_err(|_| "expected a numeric IP address and port")?;
    let can_id = match flags {
        [] => None,
        ["--can", value] => Some(parse_can_node(value)?),
        _ => return Err("expected --can NODE"),
    };
    Ok((address, can_id))
}

fn parse_can_node(value: &str) -> Result<u8, &'static str> {
    match value.parse() {
        Ok(node @ 0..=254) => Ok(node),
        _ => Err("CAN NODE must be between 0 and 254"),
    }
}

struct SerialOptions {
    baud: u32,
    can_id: Option<u8>,
}

fn parse_serial_options(
    mut flags: &[&str],
    supports_json: bool,
) -> Result<(SerialOptions, bool), &'static str> {
    let mut baud = None;
    let mut can_id = None;
    let mut json = false;
    while !flags.is_empty() {
        flags = match flags {
            ["--baud", rate, rest @ ..] if baud.is_none() => {
                baud = Some(
                    rate.parse::<std::num::NonZeroU32>()
                        .map_err(|_| "baud RATE must be a positive 32-bit integer")?
                        .get(),
                );
                rest
            }
            ["--can", node, rest @ ..] if can_id.is_none() => {
                can_id = Some(parse_can_node(node)?);
                rest
            }
            ["--json", rest @ ..] if supports_json && !json => {
                json = true;
                rest
            }
            _ => return Err("invalid or duplicate serial option"),
        };
    }
    Ok((
        SerialOptions {
            baud: baud.unwrap_or(115_200),
            can_id,
        },
        json,
    ))
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let result = match args.as_slice() {
        [] | ["--help" | "-h"] => {
            print!("{HELP}");
            return ExitCode::SUCCESS;
        }
        ["--version"] => {
            println!("controller-cli {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        ["simulate"] => simulate(DEFAULT_PORT),
        ["simulate-udp"] => simulate_udp(DEFAULT_PORT),
        ["simulate-udp", port] => match port.parse() {
            Ok(port) => simulate_udp(port),
            Err(_) => return usage_error("PORT must be an unsigned 16-bit integer"),
        },
        ["simulate", port] => match port.parse() {
            Ok(port) => simulate(port),
            Err(_) => return usage_error("PORT must be an unsigned 16-bit integer"),
        },
        [transport @ ("firmware-version" | "firmware-version-udp"), address, flags @ ..] => {
            let (json, flags) = match flags {
                ["--json", rest @ ..] | [rest @ .., "--json"] => (true, rest),
                _ => (false, flags),
            };
            let (address, node) = match parse_target(address, flags) {
                Ok(target) => target,
                Err(message) => return usage_error(message),
            };
            let query = if *transport == "firmware-version-udp" {
                query_udp
            } else {
                query_tcp
            };
            query(address, ReadCommand::FirmwareVersion, node)
                .map_err(Into::into)
                .and_then(|reply| print_firmware_version(&reply, json))
        }
        ["serial-ports"] => serial_ports(),
        [command @ ("firmware-version-serial" | "telemetry-serial"), device, flags @ ..] => {
            let identity = *command == "firmware-version-serial";
            let (options, json) = match parse_serial_options(flags, identity) {
                Ok(options) => options,
                Err(message) => return usage_error(message),
            };
            (|| {
                if identity {
                    let reply = query_serial(device, options, ReadCommand::FirmwareVersion)?;
                    print_firmware_version(&reply, json)
                } else {
                    let reply = query_serial(device, options, ReadCommand::MotorTelemetry)?;
                    print_json(&MotorTelemetry::parse(&reply)?)
                }
            })()
        }
        ["pack-lisp", input, output] => pack_lisp(Path::new(input), Path::new(output)),
        ["read-lisp", address, output, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => read_lisp(address, node, Path::new(output)),
            Err(message) => return usage_error(message),
        },
        ["lisp-stats", address, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => (|| {
                let reply = query_tcp(address, ReadCommand::LispStats { all: true }, node)?;
                print_json(&parse_lisp_stats(&reply)?)
            })(),
            Err(message) => return usage_error(message),
        },
        ["lisp-repl", address, expr, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => (|| {
                let reply = query_tcp(
                    address,
                    ReadCommand::LispRepl {
                        expression: (*expr).to_owned(),
                    },
                    node,
                )?;
                println!("{}", parse_lisp_print(&reply)?);
                Ok(())
            })(),
            Err(message) => return usage_error(message),
        },
        ["terminal", address, command, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => (|| {
                let reply = query_tcp(
                    address,
                    ReadCommand::Terminal {
                        command: (*command).to_owned(),
                        sync: true,
                    },
                    node,
                )?;
                println!("{}", parse_print(&reply)?);
                Ok(())
            })(),
            Err(message) => return usage_error(message),
        },
        ["dbc-decode", dbc_path, id_str, hex_data, flags @ ..] => {
            let extended = match flags {
                [] => false,
                ["--extended"] => true,
                _ => return usage_error("dbc-decode accepts only --extended"),
            };
            let id = if let Some(hex) = id_str
                .strip_prefix("0x")
                .or_else(|| id_str.strip_prefix("0X"))
            {
                u32::from_str_radix(hex, 16)
            } else {
                id_str.parse::<u32>()
            };
            let Ok(id) = id else {
                return usage_error("CAN_ID must be decimal or 0x-prefixed hexadecimal");
            };
            let hex_clean: String = hex_data.chars().filter(|c| !c.is_whitespace()).collect();
            if !hex_clean.len().is_multiple_of(2) || hex_clean.len() > 16 {
                return usage_error("HEX_BYTES must be 0 to 8 hex-encoded bytes");
            }
            let Ok(data) = (0..hex_clean.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex_clean[i..i + 2], 16))
                .collect::<Result<Vec<u8>, _>>()
            else {
                return usage_error("HEX_BYTES contains invalid hexadecimal characters");
            };
            (|| {
                let db = DbcDatabase::parse(&std::fs::read_to_string(dbc_path)?)?;
                let decoded = db
                    .decode_frame(id, extended, &data)
                    .ok_or("no DBC message matches that CAN ID and frame type")?;
                print_json(&decoded)
            })()
        }
        ["read-qml", address, slot, output, flags @ ..] => {
            let slot = match *slot {
                "hardware" => QmlSlot::Hardware,
                "application" => QmlSlot::Application,
                _ => return usage_error("QML slot must be hardware or application"),
            };
            match parse_target(address, flags) {
                Ok((address, node)) => read_qml(address, node, slot, Path::new(output)),
                Err(message) => return usage_error(message),
            }
        }
        ["package-info", package] => package_info(Path::new(package)),
        ["build-package", descriptor, output] => {
            build_package(Path::new(descriptor), Path::new(output))
        }
        ["battery-cutoff", cells, thresholds @ ..] => battery_calculation(cells, thresholds),
        ["drivetrain", poles, diameter, erpm, gearing @ ..] => {
            drivetrain_calculation(poles, diameter, erpm, gearing)
        }
        ["pack-firmware", input, output] => pack_firmware(Path::new(input), Path::new(output)),
        ["simulate-update", input] => simulate_firmware(Path::new(input), None),
        ["simulate-update", input, "--can", "7"] => simulate_firmware(Path::new(input), Some(7)),
        ["can-version", interface, node, flags @ ..] => {
            let json = match flags {
                [] => false,
                ["--json"] => true,
                _ => return usage_error("can-version accepts only --json after the node"),
            };
            match node.parse() {
                Ok(node @ 0..=253) => can_version(interface, node, json),
                _ => return usage_error("direct CAN node must be between 0 and 253"),
            }
        }
        ["can-scan", address] => match parse_target(address, &[]) {
            Ok((address, _)) => (|| {
                let reply = query_tcp(address, ReadCommand::CanScan, None)?;
                print_json(&controller_core::can::scan_nodes(&reply)?)
            })(),
            Err(message) => return usage_error(message),
        },
        ["telemetry", address, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => telemetry(address, node),
            Err(message) => return usage_error(message),
        },
        ["diagnostics", address, kind, flags @ ..] => {
            let kind = match *kind {
                "bms" => DiagnosticKind::Bms,
                "imu" => DiagnosticKind::Imu,
                "stats" => DiagnosticKind::Stats,
                "gnss" => DiagnosticKind::Gnss,
                "ppm" => DiagnosticKind::Ppm,
                "adc" => DiagnosticKind::Adc,
                "nunchuk" => DiagnosticKind::Nunchuk,
                _ => {
                    return usage_error(
                        "diagnostics type must be bms, imu, stats, gnss, ppm, adc or nunchuk",
                    )
                }
            };
            match parse_target(address, flags) {
                Ok((address, node)) => diagnostics(address, node, kind),
                Err(message) => return usage_error(message),
            }
        }
        ["read-custom-config", address, index, flags @ ..] => {
            let Ok(index) = index.parse() else {
                return usage_error("custom configuration slot must be a byte");
            };
            match parse_target(address, flags) {
                Ok((address, node)) => read_custom_config(address, node, index),
                Err(message) => return usage_error(message),
            }
        }
        ["sd-list", address, path, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => device_files::ls(address, node, path),
            Err(message) => return usage_error(message),
        },
        ["sd-download", address, path, output, flags @ ..] => match parse_target(address, flags) {
            Ok((address, node)) => device_files::download(address, node, path, Path::new(output)),
            Err(message) => return usage_error(message),
        },
        ["read-config", address, kind, schema, flags @ ..] => {
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                _ => return usage_error("configuration kind must be motor or app"),
            };
            match parse_target(address, flags) {
                Ok((address, node)) => read_config(address, node, kind, Path::new(schema)),
                Err(message) => return usage_error(message),
            }
        }
        ["config-diff", kind, schema, before, after] => {
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                "custom" => ConfigKind::Custom,
                _ => return usage_error("configuration kind must be motor, app or custom"),
            };
            config_diff(kind, Path::new(schema), Path::new(before), Path::new(after))
        }
        ["legacy-backups", path] => legacy_backups(Path::new(path), None),
        ["legacy-backups", path, "--extract", index, kind] => {
            let Ok(index) = index.parse::<std::num::NonZeroUsize>() else {
                return usage_error("backup INDEX must be a positive integer");
            };
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                "custom" => ConfigKind::Custom,
                _ => return usage_error("configuration kind must be motor, app or custom"),
            };
            legacy_backups(Path::new(path), Some((index.get(), kind)))
        }
        _ => return usage_error("invalid arguments"),
    };
    if let Err(error) = result {
        eprintln!("controller-cli: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn usage_error(message: &str) -> ExitCode {
    eprintln!("controller-cli: {message}\n\n{HELP}");
    ExitCode::from(2)
}
