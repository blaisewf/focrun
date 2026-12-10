// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::Duration;

use controller_core::frame::{self, Decoder};
use controller_core::version::{version_request, FirmwareVersion};
use virtual_controller::{VirtualController, DEMO_CAN, DEMO_CAN_ID, DEMO_LOCAL};

#[test]
fn discovers_local_and_forwarded_nodes_over_loopback() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let mut socket = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let server = std::thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut peer = VirtualController::new(DEMO_LOCAL).unwrap();
        peer.add_can_node(DEMO_CAN_ID, DEMO_CAN).unwrap();
        peer.serve(&mut client).unwrap();
    });

    let mut requests = frame::encode(&version_request(Some(6))).unwrap();
    requests.extend(frame::encode(&version_request(None)).unwrap());
    requests.extend(frame::encode(&version_request(Some(DEMO_CAN_ID))).unwrap());
    for chunk in requests.chunks(3) {
        socket.write_all(chunk).unwrap();
    }
    socket.shutdown(std::net::Shutdown::Write).unwrap();
    let mut wire = Vec::new();
    socket.read_to_end(&mut wire).unwrap();
    server.join().unwrap();

    let mut responses = Vec::new();
    Decoder::default().push(&wire, |frame| responses.push(frame.to_vec()));
    assert_eq!(responses.len(), 2);
    let local = FirmwareVersion::parse(&responses[0]).unwrap();
    assert_eq!(
        (local.major, local.minor, local.hardware_name),
        (8, 0, "SIM-LOCAL")
    );
    assert_eq!(local.hardware_config_crc, Some(0x01234567));
    assert_eq!(local.lisp_bytecode_version, Some(1));
    let forwarded = FirmwareVersion::parse(&responses[1]).unwrap();
    assert_eq!(
        (forwarded.major, forwarded.minor, forwarded.hardware_name),
        (3, 55, "SIM-CAN")
    );
    assert_eq!(forwarded.uuid, None);
}
