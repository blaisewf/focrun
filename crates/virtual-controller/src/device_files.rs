// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::device_files::{FILE_LIST, FILE_READ};
use controller_core::frame;

const SESSION_LOG: &[u8] = include_bytes!("../../../resources/simulator/session.csv");

pub(crate) fn reply(command: u8, body: &[u8]) -> Option<Vec<u8>> {
    let (path, rest) = body.split_at(body.iter().position(|&byte| byte == 0)?);
    let mut reply = vec![command];
    match command {
        FILE_LIST => match (path, rest) {
            (b"/", b"\0\0") => {
                reply.push(0);
                entry(&mut reply, true, 2, b"logs");
            }
            (b"/logs", b"\0\0") => {
                reply.push(1);
                entry(&mut reply, false, 0, b"empty.csv");
            }
            (b"/logs", b"\0empty.csv\0") => {
                reply.push(0);
                entry(&mut reply, false, SESSION_LOG.len() as u32, b"session.csv");
            }
            _ => reply.push(0),
        },
        FILE_READ => {
            let offset = u32::from_be_bytes(rest.get(1..)?.try_into().ok()?);
            reply.extend(offset.to_be_bytes());
            if path == b"/logs/session.csv" {
                reply.extend((SESSION_LOG.len() as u32).to_be_bytes());
                reply.extend(SESSION_LOG.get(offset as usize..)?.iter().take(400));
            } else {
                reply.extend(0u32.to_be_bytes());
            }
        }
        _ => return None,
    }
    frame::encode(&reply).ok()
}

fn entry(reply: &mut Vec<u8>, directory: bool, size: u32, name: &[u8]) {
    reply.push(u8::from(directory));
    reply.extend(size.to_be_bytes());
    reply.extend(name);
    reply.push(0);
}
