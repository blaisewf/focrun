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

fn sd_exchange(peer: &mut VirtualController, request: &[u8]) -> Vec<u8> {
    let mut reply = Vec::new();
    peer.receive(&frame::encode(request).unwrap(), |wire| {
        Decoder::default().push(wire, |payload| reply.extend(payload));
    });
    reply
}

#[test]
fn manages_virtual_sd_files_and_verifies_reads_after_mutations() {
    use controller_core::device_files::{
        DeviceFileError, DirectoryListing, FileDownload, FileMutation,
    };

    let mut peer = VirtualController::demo().unwrap();
    let mut exchange = |mutation: FileMutation<'_>| {
        let reply = sd_exchange(&mut peer, &mutation.request().unwrap());
        mutation.accept(&reply)
    };
    exchange(FileMutation::CreateDirectory("/logs/new")).unwrap();
    assert_eq!(
        exchange(FileMutation::CreateDirectory("/logs/new")),
        Err(DeviceFileError::Rejected)
    );

    let path = "/logs/new/record.bin";
    let input = [0x12; 385];
    let write = |path, offset, data| FileMutation::Write {
        path,
        offset,
        total: 385,
        data,
    };
    exchange(write(path, 0, &input[..384])).unwrap();
    assert_eq!(
        exchange(write("/logs/new/wrong.bin", 384, &input[384..])),
        Err(DeviceFileError::Rejected)
    );
    assert_eq!(
        exchange(write(path, 383, &input[384..])),
        Err(DeviceFileError::Rejected)
    );
    exchange(write(path, 384, &input[384..])).unwrap();

    let mut download = FileDownload::new(path.into(), input.len() as u32, 1024).unwrap();
    let reply = sd_exchange(&mut peer, &download.next_request().unwrap().request(None));
    assert_eq!(download.accept(&reply).unwrap(), input);
    assert!(download.next_request().is_none());

    let overwrite = FileMutation::Write {
        path,
        offset: 0,
        total: 0,
        data: b"",
    };
    overwrite
        .accept(&sd_exchange(&mut peer, &overwrite.request().unwrap()))
        .unwrap();
    let mut empty = FileDownload::new(path.into(), 0, 1024).unwrap();
    let reply = sd_exchange(&mut peer, &empty.next_request().unwrap().request(None));
    assert!(empty.accept(&reply).unwrap().is_empty());

    let remove = FileMutation::Remove("/logs/new");
    remove
        .accept(&sd_exchange(&mut peer, &remove.request().unwrap()))
        .unwrap();
    let mut listing = DirectoryListing::new("/logs/new".into()).unwrap();
    let reply = sd_exchange(&mut peer, &listing.next_request().unwrap().request(None));
    assert!(listing.accept(&reply).unwrap().is_empty());
    assert_eq!(sd_exchange(&mut peer, b"\x90/\0"), b"\x90\0");
}
