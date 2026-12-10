// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::can::{
    fragment, ping, pong, CanAssembler, CanData, CanError, CanMode, DEFAULT_HOST_NODE,
};

#[test]
fn short_commands_and_ping_match_firmware_can_ids() {
    let wire = fragment(7, DEFAULT_HOST_NODE, CanMode::Process, &[0]).unwrap();
    assert_eq!(wire[0].id, 0x807);
    assert_eq!(wire[0].payload(), [254, 0, 0]);
    assert_eq!(ping(7, 254).id, 0x1107);
    let response = CanData::from_extended(0x12fe, &[7, 2]).unwrap();
    assert_eq!(pong(&response, DEFAULT_HOST_NODE), Some((7, Some(2))));
}

#[test]
fn long_configuration_uses_offsets_and_checks_crc() {
    let payload: Vec<_> = (0..512).map(|value| (value % 251) as u8).collect();
    let mut frames = fragment(254, 7, CanMode::Reply, &payload).unwrap();
    assert_eq!(frames[36].id, 0x5fe);
    assert_eq!(frames[36].payload()[0], 252);
    assert_eq!(frames[37].id, 0x6fe);
    assert_eq!(frames[37].payload()[..2], 259u16.to_be_bytes());
    assert_eq!(frames.last().unwrap().payload()[..4], [7, 1, 2, 0]);
    let last = frames.pop().unwrap();
    let mut assembler = CanAssembler::new(254);
    for frame in frames.iter().rev() {
        assert!(assembler.push(frame).unwrap().is_none());
    }
    let reply = assembler.push(&last).unwrap().unwrap();
    assert_eq!(reply.sender, 7);
    assert_eq!(reply.payload, payload);
    assert_eq!(assembler.push(&last), Err(CanError::Incomplete));
    for frame in &frames {
        assembler.push(frame).unwrap();
    }
    assembler
        .push(&CanData::from_extended(0x5fe, &[1, 0xff]).unwrap())
        .unwrap();
    assert_eq!(assembler.push(&last), Err(CanError::Crc));
}
#[test]
fn scan_preserves_legal_node_ids_and_rejects_malformed_discovery_replies() {
    use controller_core::can::{scan_nodes, CanError, SCAN_COMMAND};

    assert_eq!(scan_nodes(&[SCAN_COMMAND, 254, 7, 0]).unwrap(), [0, 7, 254]);
    assert!(scan_nodes(&[SCAN_COMMAND]).unwrap().is_empty());
    for reply in [
        &[][..],
        &[34, 7],
        &[SCAN_COMMAND, 255],
        &[SCAN_COMMAND, 7, 7],
    ] {
        assert_eq!(scan_nodes(reply), Err(CanError::Discovery));
    }
}
