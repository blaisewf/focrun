// SPDX-License-Identifier: GPL-3.0-or-later
// Wire formats match VESC firmware comm/commands.c and VESC Tool commands.cpp.
// Copyright Benjamin Vedder and contributors.

use crate::version::FORWARD_CAN_COMMAND;

pub const TERMINAL_CMD: u8 = 20;
pub const PRINT: u8 = 21;
pub const TERMINAL_CMD_SYNC: u8 = 64;
pub const MAX_COMMAND_BYTES: usize = 511;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TerminalError {
    #[error("terminal command cannot be empty")]
    Empty,
    #[error("terminal command exceeds {MAX_COMMAND_BYTES} bytes")]
    TooLong,
    #[error("terminal command contains control characters")]
    ControlCharacter,
    #[error("expected a controller terminal print reply")]
    WrongCommand,
}

pub fn validate_command(command: &str) -> Result<&str, TerminalError> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err(TerminalError::Empty);
    }
    if trimmed.len() > MAX_COMMAND_BYTES {
        return Err(TerminalError::TooLong);
    }
    if trimmed
        .bytes()
        .any(|b| b == 0 || b == b'\r' || b == b'\n' || (b < 0x20 && b != b'\t'))
    {
        return Err(TerminalError::ControlCharacter);
    }
    Ok(trimmed)
}

pub fn encode_command(
    command: &str,
    sync: bool,
    can_id: Option<u8>,
) -> Result<Vec<u8>, TerminalError> {
    let trimmed = validate_command(command)?;
    let cmd_id = if sync {
        TERMINAL_CMD_SYNC
    } else {
        TERMINAL_CMD
    };
    let mut bytes = match can_id {
        None => Vec::with_capacity(1 + trimmed.len()),
        Some(node) => {
            let mut out = Vec::with_capacity(3 + trimmed.len());
            out.push(FORWARD_CAN_COMMAND);
            out.push(node);
            out
        }
    };
    bytes.push(cmd_id);
    bytes.extend_from_slice(trimmed.as_bytes());
    Ok(bytes)
}

pub fn parse_print(payload: &[u8]) -> Result<String, TerminalError> {
    let body = payload
        .strip_prefix(&[PRINT])
        .ok_or(TerminalError::WrongCommand)?;
    let body = body.strip_suffix(&[0]).unwrap_or(body);
    Ok(String::from_utf8_lossy(body).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_direct_and_forwarded_terminal_commands() {
        assert_eq!(encode_command("help", false, None).unwrap(), b"\x14help");
        assert_eq!(
            encode_command("  hw_status  ", true, Some(7)).unwrap(),
            b"\x22\x07\x40hw_status"
        );
        assert_eq!(
            encode_command("   ", false, None),
            Err(TerminalError::Empty)
        );
        assert_eq!(
            encode_command("help\nfaults", false, None),
            Err(TerminalError::ControlCharacter)
        );
        assert_eq!(
            encode_command(&"a".repeat(MAX_COMMAND_BYTES + 1), false, None),
            Err(TerminalError::TooLong)
        );
    }

    #[test]
    fn parses_print_replies_with_or_without_nul() {
        assert_eq!(
            parse_print(b"\x15Uptime: 12.3 s").unwrap(),
            "Uptime: 12.3 s"
        );
        assert_eq!(parse_print(b"\x15OK\0").unwrap(), "OK");
        assert_eq!(parse_print(b"\x14nope"), Err(TerminalError::WrongCommand));
    }
}
