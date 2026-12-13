// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener, UdpSocket};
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
use controller_core::sampled_data::DebugSamplingMode;
use controller_core::setup::{CellCutoff, Gearing, SetupInput};
use controller_core::telemetry::MotorTelemetry;
use controller_core::terminal::parse_print;
use controller_core::version::FirmwareVersion;
use controller_host::query_udp;
use virtual_controller::VirtualController;

mod device_files;
mod operations;
mod packages;
mod transport;

use packages::{build_package, create_output, pack_lisp, package_info};
use transport::{parse_can_node, parse_target_with_flags, query_serial, CliTarget};

const DEFAULT_PORT: u16 = 65102;
const TIMEOUT: Duration = Duration::from_secs(3);

type CommandResult = Result<(), Box<dyn std::error::Error>>;

fn program_name() -> String {
    std::env::args_os()
        .next()
        .and_then(|arg| {
            Path::new(&arg)
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "cs".to_owned())
}

fn format_help(bin: &str) -> String {
    format!(
        "Controller Studio CLI — local-first VESC workbench & automation tool

Usage:
  {bin} <command> [arguments] [options]
  {bin} help [topic]
  {bin} version

DISCOVERY & LINK
  {bin} ports                                         List native USB/UART serial ports (JSON)
  {bin} discover [--port PORT] [--timeout-ms MS]      Discover VESC Express / Wi-Fi bridges on LAN
  {bin} fw TARGET [--can NODE] [--json]               Query firmware & hardware identity
  {bin} scan TARGET                                   Scan CAN bus nodes behind TARGET
  {bin} can-version INTERFACE NODE [--json]           Query firmware identity over Linux SocketCAN

TELEMETRY & CONTROL
  {bin} telemetry TARGET [--watch MS] [--count N]     Read live motor telemetry (JSON / JSONL)
  {bin} diag TARGET <bms|imu|stats|gnss|ppm|adc|nunchuk>  Read subsystem diagnostics (JSON)
  {bin} sample TARGET [--mode ...] [--samples N]      Capture high-rate motor waveforms + FFT peak
  {bin} term TARGET COMMAND                           Execute synchronous VESC terminal command
  {bin} estop TARGET [--duration-ms MS]               Send immediate MOTOR_ESTOP + zero current
  {bin} reboot TARGET                                 Reboot target controller

CONFIGURATION
  {bin} config read TARGET <motor|app> SCHEMA         Export live controller config to XML
  {bin} config write TARGET <motor|app> SCHEMA XML [--dry-run]  4-stage readback-verified write
  {bin} config custom TARGET SLOT                     Export custom schema configuration slot
  {bin} config diff <motor|app|custom> SCHEMA A B     Compare two configuration XML files (JSON)
  {bin} config backups SETTINGS [--extract N KIND]    Inspect or extract legacy VESC Tool INI backups

FIRMWARE & SWD
  {bin} fw match IMAGE HARDWARE                       Verify firmware filename matches target board
  {bin} fw catalog                                    List known VESC board families (JSON)
  {bin} fw pack INPUT OUTPUT                          Pack BIN/HEX into staged firmware image
  {bin} fw sim INPUT [--can NODE]                     Verify firmware update in virtual bootloader
  {bin} swd connect TARGET                            Attach Black Magic SWD probe to target MCU
  {bin} swd read TARGET HEX_ADDR LENGTH               Read target flash/RAM over SWD

SD CARD FILES
  {bin} sd ls TARGET DIR                              List SD directory entries (JSON)
  {bin} sd get TARGET DEVICE_FILE OUTPUT              Download file from device SD card
  {bin} sd put TARGET LOCAL_FILE DEVICE_FILE          Upload local file to device SD card
  {bin} sd mkdir TARGET DIR                           Create directory on device SD card
  {bin} sd rm TARGET PATH                             Remove file or directory on device SD card

LISPBM, QML & PACKAGES
  {bin} lisp read TARGET OUTPUT                       Back up stored LispBM program & imports
  {bin} lisp write TARGET SOURCE                      Bundle imports and upload LispBM program
  {bin} lisp start|stop TARGET                        Start or stop the LispBM VM
  {bin} lisp stats TARGET                             Inspect LispBM CPU, heap, and bindings (JSON)
  {bin} lisp repl TARGET EXPR                         Evaluate an expression in the LispBM REPL
  {bin} lisp pack SOURCE OUTPUT                       Bundle LispBM source and imports offline
  {bin} qml read TARGET <hardware|application> OUT    Export device QML UI source
  {bin} pkg info PACKAGE                              Inspect a .vescpkg archive (JSON)
  {bin} pkg build DESCRIPTOR OUTPUT                   Build a .vescpkg from QML descriptor

CALCULATORS, LOGS & SIMULATION
  {bin} battery-cutoff CELLS [START_V END_V]          Compute pack cutoff voltages (JSON)
  {bin} drivetrain POLES DIAM_MM ERPM [M W | --ratio R]  Compute speed & gearing (JSON)
  {bin} dbc DBC_FILE CAN_ID HEX_BYTES [--extended]    Decode a CAN frame against a DBC file
  {bin} log LOG.csv                                   Summarize a realtime or controller CSV log
  {bin} sim [PORT]                                    Run loopback TCP virtual controller (CAN 0+7)
  {bin} sim-udp [PORT]                                Run loopback UDP virtual controller

TARGET formats (works on every live command; add --can NODE, --baud RATE, --password PASS):
  127.0.0.1:65102            Direct TCP controller or bridge
  tcp://HOST:PORT            TCP with hostname resolution
  udp://HOST:PORT            UDP controller
  /dev/ttyACM0 | COM3        Direct USB/UART serial port (or serial://DEVICE)
  hub://HOST:PORT/VESC_ID    VESC TCP Hub relay

Run `{bin} help <topic>` (config, fw, sd, lisp, swd, telemetry, sim) for examples.
"
    )
}

fn format_topic_help(bin: &str, topic: &str) -> Option<String> {
    let text = match topic {
        "config" | "cfg" => format!(
            "Configuration commands (`{bin} config ...`):
  {bin} config read TARGET <motor|app> SCHEMA [--can NODE]
  {bin} config write TARGET <motor|app> SCHEMA INPUT.xml [--dry-run] [--can NODE]
  {bin} config custom TARGET SLOT [--can NODE]
  {bin} config diff <motor|app|custom> SCHEMA BEFORE.xml AFTER.xml
  {bin} config backups SETTINGS [--extract INDEX <motor|app|custom>]

Examples:
  {bin} config read /dev/ttyACM0 motor resources/schemas/6.06/parameters_mcconf.xml.qz > motor.xml
  {bin} config write /dev/ttyACM0 motor resources/schemas/6.06/parameters_mcconf.xml.qz motor.xml --dry-run
  {bin} config write /dev/ttyACM0 motor resources/schemas/6.06/parameters_mcconf.xml.qz motor.xml
"
        ),
        "fw" | "firmware" => format!(
            "Firmware commands (`{bin} fw ...`):
  {bin} fw TARGET [--can NODE] [--json]
  {bin} fw match IMAGE HARDWARE_NAME
  {bin} fw catalog
  {bin} fw pack INPUT OUTPUT
  {bin} fw sim INPUT [--can NODE]

Examples:
  {bin} fw /dev/ttyACM0 --json
  {bin} fw hub://veschub.example.com:65101/my-board --password secret --json
  {bin} fw match VESC_60_mk5_6.06.bin 60_mk5
"
        ),
        "sd" | "files" => format!(
            "SD card commands (`{bin} sd ...`):
  {bin} sd ls TARGET DEVICE_DIR [--can NODE]
  {bin} sd get TARGET DEVICE_FILE OUTPUT [--can NODE]
  {bin} sd put TARGET LOCAL_FILE DEVICE_FILE [--can NODE]
  {bin} sd mkdir TARGET DEVICE_DIR [--can NODE]
  {bin} sd rm TARGET DEVICE_PATH [--can NODE]

Examples:
  {bin} sd ls 127.0.0.1:65102 /logs
  {bin} sd get 127.0.0.1:65102 /logs/session.csv ./session.csv
  {bin} sd put /dev/ttyACM0 ./notes.txt /logs/notes.txt
"
        ),
        "lisp" | "lbm" => format!(
            "LispBM commands (`{bin} lisp ...`):
  {bin} lisp read TARGET OUTPUT [--can NODE]
  {bin} lisp write TARGET SOURCE [--can NODE]
  {bin} lisp start TARGET [--can NODE]
  {bin} lisp stop TARGET [--can NODE]
  {bin} lisp stats TARGET [--can NODE]
  {bin} lisp repl TARGET EXPRESSION [--can NODE]
  {bin} lisp pack SOURCE OUTPUT

Examples:
  {bin} lisp stats /dev/ttyACM0
  {bin} lisp repl /dev/ttyACM0 \"(+ 10 32)\"
  {bin} lisp write /dev/ttyACM0 ./my-script.lisp
"
        ),
        "swd" => format!(
            "Black Magic SWD programmer commands (`{bin} swd ...`):
  {bin} swd connect TARGET [--can NODE]
  {bin} swd read TARGET HEX_ADDRESS LENGTH [--can NODE]

Examples:
  {bin} swd connect /dev/ttyACM0
  {bin} swd read /dev/ttyACM0 0x08000000 64
"
        ),
        "telemetry" | "diag" | "control" => format!(
            "Telemetry, diagnostics & safety control:
  {bin} telemetry TARGET [--watch MS] [--count N] [--can NODE]
  {bin} diag TARGET <bms|imu|stats|gnss|ppm|adc|nunchuk> [--can NODE]
  {bin} sample TARGET [--mode now|start|start-now|last] [--samples N] [--decimation D]
  {bin} term TARGET COMMAND [--can NODE]
  {bin} estop TARGET [--duration-ms MS] [--can NODE]
  {bin} reboot TARGET [--can NODE]

Examples:
  {bin} telemetry /dev/ttyACM0 --watch 250 --count 10
  {bin} diag 127.0.0.1:65102 bms
  {bin} estop /dev/ttyACM0
"
        ),
        "sim" | "simulate" => format!(
            "Virtual controller simulation:
  {bin} sim [PORT]      Start TCP virtual controller on 127.0.0.1 (default port 65102)
  {bin} sim-udp [PORT]  Start UDP virtual controller on 127.0.0.1 (default port 65102)

Examples:
  {bin} sim
  {bin} fw 127.0.0.1:65102 --json
  {bin} fw 127.0.0.1:65102 --can 7 --json
"
        ),
        _ => return None,
    };
    Some(text)
}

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

fn read_config(target: &CliTarget, kind: ConfigKind, path: &Path) -> CommandResult {
    let schema = read_local_schema(path)?;
    let command = ReadCommand::config(kind, false).ok_or("expected motor or app configuration")?;
    let reply = target.query(command.clone())?;
    let body = command
        .reply_body(&reply)
        .ok_or("controller returned an unexpected command")?;
    let config = schema.decode_config(body)?;
    io::stdout()
        .lock()
        .write_all(config.to_xml(&schema, kind).as_bytes())?;
    Ok(())
}

pub(crate) fn read_local_schema(path: &Path) -> Result<Schema, Box<dyn std::error::Error>> {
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

fn read_custom_config(target: &CliTarget, index: u8) -> CommandResult {
    let identity = target.query(ReadCommand::FirmwareVersion)?;
    let firmware = FirmwareVersion::parse(&identity)?;
    if index >= firmware.custom_configs.unwrap_or(0) {
        return Err("controller does not advertise that custom configuration slot".into());
    }
    let mut download = CustomSchemaDownload::new(index);
    while let Some(request) = download.next_request() {
        let reply = target.query(request)?;
        download.accept(&reply)?;
    }
    let schema = Schema::from_qt_compressed(&download.finish()?)?;
    let request = ReadCommand::CustomConfig {
        index,
        defaults: false,
    };
    let reply = target.query(request.clone())?;
    let body = request
        .reply_body(&reply)
        .ok_or("controller returned an unexpected custom slot")?;
    let config = schema.decode_config(body)?;
    io::stdout()
        .lock()
        .write_all(config.to_xml(&schema, ConfigKind::Custom).as_bytes())?;
    Ok(())
}

fn read_lisp(target: &CliTarget, output: &Path) -> CommandResult {
    let identity = target.query(ReadCommand::FirmwareVersion)?;
    if FirmwareVersion::parse(&identity)?.major < 6 {
        return Err("LispBM reads require firmware 6.00 or later".into());
    }
    let bytes = read_code_bytes(target, CodeRead::default())?;
    if bytes.is_empty() {
        return Err("the controller has no stored LispBM program".into());
    }
    create_output(output, &bytes)?;
    Ok(())
}

fn read_qml(target: &CliTarget, slot: QmlSlot, output: &Path) -> CommandResult {
    let identity = target.query(ReadCommand::FirmwareVersion)?;
    if slot.advertised_mode(FirmwareVersion::parse(&identity)?.qml_modes) == 0 {
        return Err("the controller does not advertise that QML slot".into());
    }
    let bytes = read_code_bytes(target, CodeRead::qml(slot))?;
    if bytes.is_empty() {
        return Err("the selected QML slot is empty".into());
    }
    let source = decode_qml_source(&bytes)?;
    create_output(output, source.as_bytes())?;
    Ok(())
}

fn read_code_bytes(
    target: &CliTarget,
    mut read: CodeRead,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    while let Some(command) = read.next_request() {
        let reply = target.query(command)?;
        bytes.extend(read.accept(&reply)?);
    }
    Ok(bytes)
}

fn diagnostics(target: &CliTarget, kind: DiagnosticKind) -> CommandResult {
    let reply = target.query(ReadCommand::Diagnostics(kind))?;
    print_json(&DiagnosticSnapshot::parse(&reply)?)
}

pub(crate) fn print_json(value: &impl serde::Serialize) -> CommandResult {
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

fn parse_u32_hex_or_dec(raw: &str) -> Result<u32, &'static str> {
    if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
        u32::from_str_radix(hex, 16)
    } else {
        raw.parse::<u32>()
    }
    .map_err(|_| "expected decimal or 0x-prefixed hexadecimal unsigned 32-bit integer")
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

/// Normalize modern `cs <group> <verb>` & short aliases into canonical command slices
/// while preserving 100% compatibility with legacy flat subcommands.
fn normalize_command<'a>(raw: &[&'a str]) -> Vec<&'a str> {
    match raw {
        // Short single-word aliases
        ["sim", rest @ ..] => [&["simulate"], rest].concat(),
        ["sim-udp", rest @ ..] => [&["simulate-udp"], rest].concat(),
        ["ports", rest @ ..] => [&["serial-ports"], rest].concat(),
        ["discover", rest @ ..] => [&["discover-lan"], rest].concat(),
        ["scan", rest @ ..] => [&["can-scan"], rest].concat(),
        ["diag", rest @ ..] => [&["diagnostics"], rest].concat(),
        ["sample", rest @ ..] => [&["sample-motor"], rest].concat(),
        ["term", rest @ ..] => [&["terminal"], rest].concat(),
        ["estop", rest @ ..] => [&["stop"], rest].concat(),
        ["dbc", rest @ ..] => [&["dbc-decode"], rest].concat(),
        ["log", rest @ ..] => [&["log-info"], rest].concat(),

        // Grouped `cs fw ...`
        ["fw", "match", rest @ ..] => [&["firmware-match"], rest].concat(),
        ["fw", "catalog", rest @ ..] => [&["firmware-catalog"], rest].concat(),
        ["fw", "pack", rest @ ..] => [&["pack-firmware"], rest].concat(),
        ["fw", "sim", rest @ ..] => [&["simulate-update"], rest].concat(),
        ["fw", rest @ ..] => [&["firmware-version"], rest].concat(),

        // Grouped `cs config ...` / `cs cfg ...`
        ["config" | "cfg", "read", rest @ ..] => [&["read-config"], rest].concat(),
        ["config" | "cfg", "write", rest @ ..] => [&["write-config"], rest].concat(),
        ["config" | "cfg", "custom", rest @ ..] => [&["read-custom-config"], rest].concat(),
        ["config" | "cfg", "diff", rest @ ..] => [&["config-diff"], rest].concat(),
        ["config" | "cfg", "backups", rest @ ..] => [&["legacy-backups"], rest].concat(),

        // Grouped `cs sd ...`
        ["sd", "ls" | "list", rest @ ..] => [&["sd-list"], rest].concat(),
        ["sd", "get" | "download", rest @ ..] => [&["sd-download"], rest].concat(),
        ["sd", "put" | "upload", rest @ ..] => [&["sd-upload"], rest].concat(),
        ["sd", "mkdir", rest @ ..] => [&["sd-mkdir"], rest].concat(),
        ["sd", "rm" | "remove", rest @ ..] => [&["sd-remove"], rest].concat(),

        // Grouped `cs lisp ...`
        ["lisp", "read", rest @ ..] => [&["read-lisp"], rest].concat(),
        ["lisp", "write", rest @ ..] => [&["write-lisp"], rest].concat(),
        ["lisp", "pack", rest @ ..] => [&["pack-lisp"], rest].concat(),
        ["lisp", "stats", rest @ ..] => [&["lisp-stats"], rest].concat(),
        ["lisp", "repl", rest @ ..] => [&["lisp-repl"], rest].concat(),
        ["lisp", "start", spec, rest @ ..] => [&["lisp-control", *spec, "start"], rest].concat(),
        ["lisp", "stop", spec, rest @ ..] => [&["lisp-control", *spec, "stop"], rest].concat(),

        // Grouped `cs swd ...`
        ["swd", "connect", rest @ ..] => [&["swd-connect"], rest].concat(),
        ["swd", "read", rest @ ..] => [&["swd-read"], rest].concat(),

        // Grouped `cs qml ...` & `cs pkg ...`
        ["qml", "read", rest @ ..] => [&["read-qml"], rest].concat(),
        ["pkg", "info", rest @ ..] => [&["package-info"], rest].concat(),
        ["pkg", "build", rest @ ..] => [&["build-package"], rest].concat(),

        _ => raw.to_vec(),
    }
}

pub fn run() -> ExitCode {
    let bin = program_name();
    let owned: Vec<_> = std::env::args().skip(1).collect();
    let raw: Vec<_> = owned.iter().map(String::as_str).collect();

    match raw.as_slice() {
        [] | ["help"] | ["--help" | "-h"] => {
            print!("{}", format_help(&bin));
            return ExitCode::SUCCESS;
        }
        ["help", topic] | [topic, "--help" | "-h"] => {
            if let Some(help) = format_topic_help(&bin, topic) {
                print!("{help}");
                return ExitCode::SUCCESS;
            }
            print!("{}", format_help(&bin));
            return ExitCode::SUCCESS;
        }
        ["version"] | ["--version" | "-V"] => {
            println!("{bin} {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        _ => {}
    }

    let args = normalize_command(&raw);
    let result = match args.as_slice() {
        ["simulate"] => simulate(DEFAULT_PORT),
        ["simulate-udp"] => simulate_udp(DEFAULT_PORT),
        ["simulate-udp", port] => match port.parse() {
            Ok(port) => simulate_udp(port),
            Err(_) => return usage_error(&bin, "PORT must be an unsigned 16-bit integer"),
        },
        ["simulate", port] => match port.parse() {
            Ok(port) => simulate(port),
            Err(_) => return usage_error(&bin, "PORT must be an unsigned 16-bit integer"),
        },
        ["discover-lan", flags @ ..] => {
            let mut port = DEFAULT_PORT;
            let mut timeout_ms = 800u32;
            let mut rest = flags;
            while !rest.is_empty() {
                rest = match rest {
                    ["--port", p, tail @ ..] => match p.parse() {
                        Ok(val) => {
                            port = val;
                            tail
                        }
                        Err(_) => {
                            return usage_error(&bin, "PORT must be an unsigned 16-bit integer")
                        }
                    },
                    ["--timeout-ms", ms, tail @ ..] => match ms.parse() {
                        Ok(val) => {
                            timeout_ms = val;
                            tail
                        }
                        Err(_) => {
                            return usage_error(&bin, "timeout-ms must be an unsigned integer")
                        }
                    },
                    _ => {
                        return usage_error(
                            &bin,
                            "discover-lan accepts --port PORT and --timeout-ms MS",
                        )
                    }
                };
            }
            operations::discover_lan(port, timeout_ms)
        }
        ["firmware-version", spec, flags @ ..] => {
            let (target, opts) = match parse_target_with_flags(spec, flags, true, false) {
                Ok(parsed) => parsed,
                Err(message) => return usage_error(&bin, &message),
            };
            target
                .query(ReadCommand::FirmwareVersion)
                .map_err(Into::into)
                .and_then(|reply| print_firmware_version(&reply, opts.json))
        }
        ["firmware-version-udp", address, flags @ ..] => {
            let (json, flags) = match flags {
                ["--json", rest @ ..] | [rest @ .., "--json"] => (true, rest),
                _ => (false, flags),
            };
            let addr = match address.parse() {
                Ok(addr) => addr,
                Err(_) => return usage_error(&bin, "expected a numeric IP address and port"),
            };
            let node = match flags {
                [] => None,
                ["--can", value] => match parse_can_node(value) {
                    Ok(n) => Some(n),
                    Err(msg) => return usage_error(&bin, msg),
                },
                _ => return usage_error(&bin, "expected --can NODE"),
            };
            query_udp(addr, ReadCommand::FirmwareVersion, node)
                .map_err(Into::into)
                .and_then(|reply| print_firmware_version(&reply, json))
        }
        ["serial-ports"] => serial_ports(),
        [command @ ("firmware-version-serial" | "telemetry-serial"), device, flags @ ..] => {
            let identity = *command == "firmware-version-serial";
            let (options, json) = match parse_serial_options(flags, identity) {
                Ok(options) => options,
                Err(message) => return usage_error(&bin, message),
            };
            (|| {
                if identity {
                    let reply = query_serial(
                        device,
                        options.baud,
                        ReadCommand::FirmwareVersion,
                        options.can_id,
                    )?;
                    print_firmware_version(&reply, json)
                } else {
                    let reply = query_serial(
                        device,
                        options.baud,
                        ReadCommand::MotorTelemetry,
                        options.can_id,
                    )?;
                    print_json(&MotorTelemetry::parse(&reply)?)
                }
            })()
        }
        ["pack-lisp", input, output] => pack_lisp(Path::new(input), Path::new(output)),
        ["read-lisp", spec, output, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => read_lisp(&target, Path::new(output)),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["write-lisp", spec, source, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => operations::write_lisp(&target, Path::new(source)),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["lisp-control", spec, action, flags @ ..] => {
            let running = match *action {
                "start" => true,
                "stop" => false,
                _ => return usage_error(&bin, "lisp-control action must be start or stop"),
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => operations::lisp_control(&target, running),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["lisp-stats", spec, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => (|| {
                    let reply = target.query(ReadCommand::LispStats { all: true })?;
                    print_json(&parse_lisp_stats(&reply)?)
                })(),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["lisp-repl", spec, expr, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => (|| {
                    let reply = target.query(ReadCommand::LispRepl {
                        expression: (*expr).to_owned(),
                    })?;
                    println!("{}", parse_lisp_print(&reply)?);
                    Ok(())
                })(),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["terminal", spec, command, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => (|| {
                    let reply = target.query(ReadCommand::Terminal {
                        command: (*command).to_owned(),
                        sync: true,
                    })?;
                    println!("{}", parse_print(&reply)?);
                    Ok(())
                })(),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["dbc-decode", dbc_path, id_str, hex_data, flags @ ..] => {
            let extended = match flags {
                [] => false,
                ["--extended"] => true,
                _ => return usage_error(&bin, "dbc-decode accepts only --extended"),
            };
            let Ok(id) = parse_u32_hex_or_dec(id_str) else {
                return usage_error(&bin, "CAN_ID must be decimal or 0x-prefixed hexadecimal");
            };
            let hex_clean: String = hex_data.chars().filter(|c| !c.is_whitespace()).collect();
            if !hex_clean.len().is_multiple_of(2) || hex_clean.len() > 16 {
                return usage_error(&bin, "HEX_BYTES must be 0 to 8 hex-encoded bytes");
            }
            let Ok(data) = (0..hex_clean.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex_clean[i..i + 2], 16))
                .collect::<Result<Vec<u8>, _>>()
            else {
                return usage_error(&bin, "HEX_BYTES contains invalid hexadecimal characters");
            };
            (|| {
                let db = DbcDatabase::parse(&std::fs::read_to_string(dbc_path)?)?;
                let decoded = db
                    .decode_frame(id, extended, &data)
                    .ok_or("no DBC message matches that CAN ID and frame type")?;
                print_json(&decoded)
            })()
        }
        ["log-info", path] => operations::log_info(Path::new(path)),
        ["read-qml", spec, slot, output, flags @ ..] => {
            let slot = match *slot {
                "hardware" => QmlSlot::Hardware,
                "application" => QmlSlot::Application,
                _ => return usage_error(&bin, "QML slot must be hardware or application"),
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => read_qml(&target, slot, Path::new(output)),
                Err(message) => return usage_error(&bin, &message),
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
        ["simulate-update", input, "--can", node] => match parse_can_node(node) {
            Ok(id) => simulate_firmware(Path::new(input), Some(id)),
            Err(message) => return usage_error(&bin, message),
        },
        ["firmware-match", image, hardware] => operations::firmware_match(image, hardware),
        ["firmware-catalog"] => operations::firmware_catalog(),
        ["can-version", interface, node, flags @ ..] => {
            let json = match flags {
                [] => false,
                ["--json"] => true,
                _ => return usage_error(&bin, "can-version accepts only --json after the node"),
            };
            match node.parse() {
                Ok(node @ 0..=253) => can_version(interface, node, json),
                _ => return usage_error(&bin, "direct CAN node must be between 0 and 253"),
            }
        }
        ["can-scan", spec, flags @ ..] => {
            let (target, _) = match parse_target_with_flags(spec, flags, false, false) {
                Ok(parsed) => parsed,
                Err(message) => return usage_error(&bin, &message),
            };
            if target.can_id.is_some() {
                return usage_error(&bin, "can-scan does not accept --can");
            }
            (|| {
                let reply = target.query(ReadCommand::CanScan)?;
                print_json(&controller_core::can::scan_nodes(&reply)?)
            })()
        }
        ["telemetry", spec, flags @ ..] => {
            let mut watch_ms = None;
            let mut count = None;
            let mut target_flags = Vec::new();
            let mut rest = flags;
            while !rest.is_empty() {
                rest = match rest {
                    ["--watch", ms, tail @ ..] if watch_ms.is_none() => match ms.parse::<u64>() {
                        Ok(val) if val > 0 => {
                            watch_ms = Some(val);
                            tail
                        }
                        _ => {
                            return usage_error(
                                &bin,
                                "watch interval must be a positive integer (ms)",
                            )
                        }
                    },
                    ["--count", n, tail @ ..] if count.is_none() => match n.parse::<usize>() {
                        Ok(val) if val > 0 => {
                            count = Some(val);
                            tail
                        }
                        _ => return usage_error(&bin, "count must be a positive integer"),
                    },
                    [flag, val, tail @ ..]
                        if matches!(*flag, "--can" | "--baud" | "--password") =>
                    {
                        target_flags.push(*flag);
                        target_flags.push(*val);
                        tail
                    }
                    _ => return usage_error(&bin, "invalid telemetry option"),
                };
            }
            match parse_target_with_flags(spec, &target_flags, false, false) {
                Ok((target, _)) => operations::telemetry_stream(&target, watch_ms, count),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["diagnostics", spec, kind, flags @ ..] => {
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
                        &bin,
                        "diagnostics type must be bms, imu, stats, gnss, ppm, adc or nunchuk",
                    )
                }
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => diagnostics(&target, kind),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sample-motor", spec, flags @ ..] => {
            let mut mode = DebugSamplingMode::Now;
            let mut samples = 64u16;
            let mut decimation = 1u8;
            let mut target_flags = Vec::new();
            let mut rest = flags;
            while !rest.is_empty() {
                rest = match rest {
                    ["--mode", m, tail @ ..] => {
                        mode =
                            match *m {
                                "now" => DebugSamplingMode::Now,
                                "start" => DebugSamplingMode::Start,
                                "start-now" => DebugSamplingMode::StartNow,
                                "last" => DebugSamplingMode::SendLastSamples,
                                _ => return usage_error(
                                    &bin,
                                    "sample-motor --mode must be now, start, start-now, or last",
                                ),
                            };
                        tail
                    }
                    ["--samples", n, tail @ ..] => match n.parse::<u16>() {
                        Ok(val) if val > 0 => {
                            samples = val;
                            tail
                        }
                        _ => return usage_error(&bin, "sample count must be between 1 and 4096"),
                    },
                    ["--decimation", d, tail @ ..] => match d.parse::<u8>() {
                        Ok(val) if val > 0 => {
                            decimation = val;
                            tail
                        }
                        _ => return usage_error(&bin, "decimation must be between 1 and 255"),
                    },
                    [flag, val, tail @ ..]
                        if matches!(*flag, "--can" | "--baud" | "--password") =>
                    {
                        target_flags.push(*flag);
                        target_flags.push(*val);
                        tail
                    }
                    _ => return usage_error(&bin, "invalid sample-motor option"),
                };
            }
            match parse_target_with_flags(spec, &target_flags, false, false) {
                Ok((target, _)) => operations::sample_motor(&target, mode, samples, decimation),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["stop", spec, flags @ ..] => {
            let mut duration_ms = 1_000u16;
            let mut target_flags = Vec::new();
            let mut rest = flags;
            while !rest.is_empty() {
                rest = match rest {
                    ["--duration-ms", ms, tail @ ..] => match ms.parse::<u16>() {
                        Ok(val) => {
                            duration_ms = val;
                            tail
                        }
                        Err(_) => {
                            return usage_error(
                                &bin,
                                "duration-ms must be an unsigned 16-bit integer",
                            )
                        }
                    },
                    [flag, val, tail @ ..]
                        if matches!(*flag, "--can" | "--baud" | "--password") =>
                    {
                        target_flags.push(*flag);
                        target_flags.push(*val);
                        tail
                    }
                    _ => return usage_error(&bin, "invalid stop option"),
                };
            }
            match parse_target_with_flags(spec, &target_flags, false, false) {
                Ok((target, _)) => operations::emergency_stop(&target, duration_ms),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["reboot", spec, flags @ ..] => match parse_target_with_flags(spec, flags, false, false) {
            Ok((target, _)) => operations::reboot(&target),
            Err(message) => return usage_error(&bin, &message),
        },
        ["swd-connect", spec, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => operations::swd_connect(&target),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["swd-read", spec, address, length, flags @ ..] => {
            let Ok(address) = parse_u32_hex_or_dec(address) else {
                return usage_error(
                    &bin,
                    "HEX-ADDRESS must be decimal or 0x-prefixed hexadecimal",
                );
            };
            let Ok(length) = length.parse::<u16>() else {
                return usage_error(&bin, "LENGTH must be between 1 and 384 bytes");
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => operations::swd_read(&target, address, length),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["read-custom-config", spec, index, flags @ ..] => {
            let Ok(index) = index.parse() else {
                return usage_error(&bin, "custom configuration slot must be a byte");
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => read_custom_config(&target, index),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sd-list", spec, path, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => device_files::ls(&target, path),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sd-download", spec, path, output, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => device_files::download(&target, path, Path::new(output)),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sd-upload", spec, local_file, device_path, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => {
                    device_files::upload(&target, Path::new(local_file), device_path)
                }
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sd-mkdir", spec, device_path, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => device_files::mkdir(&target, device_path),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["sd-remove", spec, device_path, flags @ ..] => {
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => device_files::remove(&target, device_path),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["read-config", spec, kind, schema, flags @ ..] => {
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                _ => return usage_error(&bin, "configuration kind must be motor or app"),
            };
            match parse_target_with_flags(spec, flags, false, false) {
                Ok((target, _)) => read_config(&target, kind, Path::new(schema)),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["write-config", spec, kind, schema, input_xml, flags @ ..] => {
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                _ => return usage_error(&bin, "configuration kind must be motor or app"),
            };
            match parse_target_with_flags(spec, flags, false, true) {
                Ok((target, opts)) => operations::write_config(
                    &target,
                    kind,
                    Path::new(schema),
                    Path::new(input_xml),
                    opts.dry_run,
                ),
                Err(message) => return usage_error(&bin, &message),
            }
        }
        ["config-diff", kind, schema, before, after] => {
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                "custom" => ConfigKind::Custom,
                _ => return usage_error(&bin, "configuration kind must be motor, app or custom"),
            };
            config_diff(kind, Path::new(schema), Path::new(before), Path::new(after))
        }
        ["legacy-backups", path] => legacy_backups(Path::new(path), None),
        ["legacy-backups", path, "--extract", index, kind] => {
            let Ok(index) = index.parse::<std::num::NonZeroUsize>() else {
                return usage_error(&bin, "backup INDEX must be a positive integer");
            };
            let kind = match *kind {
                "motor" => ConfigKind::Motor,
                "app" => ConfigKind::Application,
                "custom" => ConfigKind::Custom,
                _ => return usage_error(&bin, "configuration kind must be motor, app or custom"),
            };
            legacy_backups(Path::new(path), Some((index.get(), kind)))
        }
        _ => return usage_error(&bin, "invalid arguments"),
    };
    if let Err(error) = result {
        eprintln!("{bin}: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn usage_error(bin: &str, message: &str) -> ExitCode {
    eprintln!("{bin}: {message}\n\n{}", format_help(bin));
    ExitCode::from(2)
}
