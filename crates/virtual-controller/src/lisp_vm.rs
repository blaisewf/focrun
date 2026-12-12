// SPDX-License-Identifier: GPL-3.0-or-later
// Simulated VESC terminal and LispBM runtime for hardware-free parity testing.

use std::collections::BTreeMap;

use controller_core::device_code::{LISP_GET_STATS, LISP_PRINT, LISP_REPL_CMD, LISP_SET_RUNNING};
use controller_core::frame;
use controller_core::terminal::PRINT;

use crate::telemetry::SimTelemetry;

#[derive(Debug)]
pub(crate) struct SimLispVm {
    pub running: bool,
    pub globals: BTreeMap<String, f64>,
    pub eval_count: u64,
}

impl Default for SimLispVm {
    fn default() -> Self {
        let mut globals = BTreeMap::new();
        globals.insert("vt_vin".into(), 52.6);
        globals.insert("vt_rpm".into(), 0.0);
        globals.insert("vt_temp_fet".into(), 26.8);
        globals.insert("loop_cnt".into(), 1.0);
        Self {
            running: true,
            globals,
            eval_count: 1,
        }
    }
}

impl SimLispVm {
    pub fn handle(
        &mut self,
        command: u8,
        body: &[u8],
        telemetry: Option<&SimTelemetry>,
    ) -> Option<Vec<u8>> {
        if let Some(t) = telemetry {
            let (_, rpm, _, v_deci, temp_fet, _) = t.current_state();
            self.globals
                .insert("vt_vin".into(), f64::from(v_deci) / 10.0);
            self.globals.insert("vt_rpm".into(), f64::from(rpm));
            self.globals
                .insert("vt_temp_fet".into(), f64::from(temp_fet) / 10.0);
        }
        match command {
            LISP_SET_RUNNING => {
                let running = body.first().copied().unwrap_or(0) != 0;
                self.running = running;
                frame::encode(&[LISP_SET_RUNNING, 1]).ok()
            }
            LISP_GET_STATS => {
                let print_all = body.first().copied().unwrap_or(1) != 0;
                let cpu = if self.running { 420i16 } else { 0i16 }; // 4.20%
                let heap = 1850i16; // 18.50%
                let mem = 1240i16; // 12.40%
                let stack = 0i16;
                let mut reply = vec![LISP_GET_STATS];
                for val in [cpu, heap, mem, stack] {
                    reply.extend(val.to_be_bytes());
                }
                reply.push(0); // result cstr
                for (name, &value) in &self.globals {
                    if reply.len() > 300 {
                        break;
                    }
                    let is_vt = name.len() >= 2
                        && name.as_bytes()[0].eq_ignore_ascii_case(&b'v')
                        && name.as_bytes()[1].eq_ignore_ascii_case(&b't');
                    if print_all || is_vt {
                        reply.extend_from_slice(name.as_bytes());
                        reply.push(0);
                        reply.extend((value as f32).to_be_bytes());
                    }
                }
                frame::encode(&reply).ok()
            }
            LISP_REPL_CMD => {
                self.eval_count += 1;
                self.globals
                    .insert("loop_cnt".into(), self.eval_count as f64);
                let expr = String::from_utf8_lossy(body).trim().to_owned();
                let output = self.eval_repl(&expr, telemetry);
                let mut reply = Vec::with_capacity(1 + output.len());
                reply.push(LISP_PRINT);
                reply.extend_from_slice(output.as_bytes());
                frame::encode(&reply).ok()
            }
            _ => None,
        }
    }

    fn eval_repl(&mut self, expr: &str, telemetry: Option<&SimTelemetry>) -> String {
        if expr.is_empty() {
            return ">".into();
        }
        match expr {
            ":help" => "== Special Commands ==\n:help   Print this help text\n:info   Print VM memory and status\n:env    Print global variables\n:reset  Reset simulated LBM runtime".into(),
            ":info" => format!(
                "LispBM Virtual Runtime\nRunning: {}\nCPU: {:.1}%\nHeap: 18.5%\nMemory: 12.4%\nGlobals: {}",
                self.running,
                if self.running { 4.2 } else { 0.0 },
                self.globals.len()
            ),
            ":env" => self
                .globals
                .iter()
                .map(|(k, v)| format!("{k} = {v:.3}"))
                .collect::<Vec<_>>()
                .join("\n"),
            ":reset" => {
                *self = Self::default();
                "LispBM runtime reset.".into()
            }
            _ => match eval_sexpr(expr, &mut self.globals, telemetry) {
                Ok(val) => format!("> {val}"),
                Err(err) => format!("Error: {err}"),
            },
        }
    }
}

fn eval_sexpr(
    input: &str,
    globals: &mut BTreeMap<String, f64>,
    telemetry: Option<&SimTelemetry>,
) -> Result<String, String> {
    let trimmed = input.trim();
    if let Ok(num) = trimmed.parse::<f64>() {
        return Ok(format_num(num));
    }
    if let Some(&val) = globals.get(trimmed) {
        return Ok(format_num(val));
    }
    let inner = trimmed
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .ok_or_else(|| format!("unbound symbol or invalid expression: {trimmed}"))?
        .trim();
    let tokens: Vec<&str> = inner.split_whitespace().collect();
    let (&op, args) = tokens
        .split_first()
        .ok_or_else(|| "empty expression".to_owned())?;

    let resolve_num = |tok: &str, g: &BTreeMap<String, f64>| -> Result<f64, String> {
        if let Ok(n) = tok.parse::<f64>() {
            Ok(n)
        } else if let Some(&v) = g.get(tok) {
            Ok(v)
        } else {
            Err(format!("expected number or symbol, got {tok}"))
        }
    };

    match op {
        "get-vin" => {
            let v = telemetry
                .map(|t| f64::from(t.current_state().3) / 10.0)
                .unwrap_or(52.6);
            Ok(format_num(v))
        }
        "get-rpm" => {
            let rpm = telemetry
                .map(|t| f64::from(t.current_state().1))
                .unwrap_or(0.0);
            Ok(format_num(rpm))
        }
        "get-current" => {
            let curr = telemetry
                .map(|t| f64::from(t.current_state().0) / 100.0)
                .unwrap_or(0.0);
            Ok(format_num(curr))
        }
        "get-duty" => {
            let duty = telemetry
                .map(|t| f64::from(t.current_state().2) / 1000.0)
                .unwrap_or(0.0);
            Ok(format_num(duty))
        }
        "get-temp-fet" => {
            let temp = telemetry
                .map(|t| f64::from(t.current_state().4) / 10.0)
                .unwrap_or(26.8);
            Ok(format_num(temp))
        }
        "get-temp-mot" => {
            let temp = telemetry
                .map(|t| f64::from(t.current_state().5) / 10.0)
                .unwrap_or(32.6);
            Ok(format_num(temp))
        }
        "get-batt" => Ok("0.83".into()),
        "print" => Ok(args.join(" ").trim_matches('"').to_owned()),
        "define" | "def" | "setvar" => {
            if args.len() != 2 {
                return Err(format!("{op} expects a name and a value"));
            }
            let val = resolve_num(args[1], globals)?;
            globals.insert(args[0].to_owned(), val);
            Ok(format_num(val))
        }
        "+" => {
            let mut sum = 0.0;
            for a in args {
                sum += resolve_num(a, globals)?;
            }
            Ok(format_num(sum))
        }
        "-" => {
            if args.is_empty() {
                return Err("- expects at least one argument".into());
            }
            let first = resolve_num(args[0], globals)?;
            if args.len() == 1 {
                return Ok(format_num(-first));
            }
            let mut acc = first;
            for a in &args[1..] {
                acc -= resolve_num(a, globals)?;
            }
            Ok(format_num(acc))
        }
        "*" => {
            let mut prod = 1.0;
            for a in args {
                prod *= resolve_num(a, globals)?;
            }
            Ok(format_num(prod))
        }
        "/" => {
            if args.len() < 2 {
                return Err("/ expects at least two arguments".into());
            }
            let mut acc = resolve_num(args[0], globals)?;
            for a in &args[1..] {
                let d = resolve_num(a, globals)?;
                if d == 0.0 {
                    return Err("division by zero".into());
                }
                acc /= d;
            }
            Ok(format_num(acc))
        }
        _ => Err(format!("unsupported simulated LispBM form: ({op} ...)")),
    }
}

fn format_num(value: f64) -> String {
    if (value - value.round()).abs() < 1e-9 && value.abs() < 1e12 {
        format!("{}", value.round() as i64)
    } else {
        format!("{value:.4}")
    }
}

pub(crate) fn terminal_reply(
    command_text: &str,
    hw_name: &str,
    can_id: u8,
    can_nodes: &[u8],
    telemetry: Option<&SimTelemetry>,
    lisp_running: bool,
) -> Option<Vec<u8>> {
    let cmd = command_text.trim();
    let mut parts = cmd.split_whitespace();
    let head = parts.next().unwrap_or("");
    let text = match head {
        "help" => [
            "Valid commands:",
            "help        Show this command list",
            "version     Print firmware and hardware identity",
            "hw_status   Show controller voltages, currents and temperatures",
            "faults      Print stored controller faults",
            "uptime      Show controller uptime",
            "can_devs    List discovered CAN bus devices",
            "foc_status  Show simulated FOC loop status",
            "mem         Show simulated memory usage",
            "threads     Show active firmware tasks",
            "ping        Check terminal responsiveness",
        ]
        .join("\n"),
        "version" => format!("Firmware: 8.00 (simulation)\nHardware: {hw_name}\nCAN ID: {can_id}"),
        "hw_status" => {
            if let Some(t) = telemetry {
                let (curr, rpm, duty, v_deci, fet, mot) = t.current_state();
                format!(
                    "Hardware: {hw_name}\nInput Voltage: {:.1} V\nMotor Current: {:.2} A\nDuty Cycle: {:.1}%\neRPM: {rpm}\nFET Temp: {:.1} C\nMotor Temp: {:.1} C",
                    f64::from(v_deci) / 10.0,
                    f64::from(curr) / 100.0,
                    f64::from(duty) / 10.0,
                    f64::from(fet) / 10.0,
                    f64::from(mot) / 10.0
                )
            } else {
                format!("Hardware: {hw_name}\nTelemetry unavailable")
            }
        }
        "faults" => "No faults recorded in the current session.".into(),
        "uptime" => {
            let ms = telemetry.map(|t| t.uptime_ms()).unwrap_or(0);
            format!("Uptime: {:.1} s ({ms} ms)", f64::from(ms) / 1000.0)
        }
        "can_devs" => {
            if can_nodes.is_empty() {
                "No remote CAN devices found.".into()
            } else {
                let list = can_nodes
                    .iter()
                    .map(|id| format!("CAN ID {id}: VESC (simulated)"))
                    .collect::<Vec<_>>()
                    .join("\n");
                format!("CAN devices discovered:\n{list}")
            }
        }
        "foc_status" => {
            let (curr, rpm, duty, _, _, _) =
                telemetry.map(|t| t.current_state()).unwrap_or_default();
            format!(
                "FOC Mode: Running (simulated)\nIq: {:.2} A  Id: 0.00 A\nDuty: {:.1}%  eRPM: {rpm}\nModulation: SVM  Observer: MXLEMMING",
                f64::from(curr) / 100.0,
                f64::from(duty) / 10.0
            )
        }
        "mem" => "Flash free: 248 KiB\nRAM free: 64 KiB (simulated)".into(),
        "threads" => format!(
            "main          READY\nfoc_ctrl      RUNNING\ncan_rx        WAITING\nlisp_vm       {}",
            if lisp_running { "RUNNING" } else { "STOPPED" }
        ),
        "ping" => format!("pong ({hw_name}, CAN ID {can_id})"),
        _ => format!("Invalid command: {cmd}\ntype help to list all available commands."),
    };
    let mut reply = Vec::with_capacity(1 + text.len());
    reply.push(PRINT);
    reply.extend_from_slice(text.as_bytes());
    frame::encode(&reply).ok()
}
