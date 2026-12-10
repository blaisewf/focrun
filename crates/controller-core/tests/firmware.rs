// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::firmware::{ApplicationEncoding, FirmwareError, HexImage, StagedApplication};

#[test]
fn intel_hex_preserves_addresses_and_fills_gaps_with_erased_flash() {
    let source =
        ":020000040800F2\n:020010001122BB\n:02001400334473\n:0400000508000010DF\n:00000001FF\n";
    let image = HexImage::parse(source).unwrap();
    assert_eq!(image.segments()[0].address, 0x0800_0010);
    assert_eq!(image.start_linear, Some(0x0800_0010));
    assert_eq!(
        image.flatten().unwrap(),
        (0x0800_0010, vec![0x11, 0x22, 0xff, 0xff, 0x33, 0x44])
    );
}

#[test]
fn hex_rejects_bad_checksum_overlapping_data_and_missing_end() {
    let data = ":020010001122BB";
    assert!(matches!(
        HexImage::parse(":020010001122BC\n:00000001FF"),
        Err(FirmwareError::Hex { line: 1, .. })
    ));
    assert!(matches!(
        HexImage::parse(&format!("{data}\n:0100110077"),),
        Err(FirmwareError::Hex { line: 2, .. })
    ));
    assert!(matches!(
        HexImage::parse(&format!("{data}\n:010011007777\n:00000001FF")),
        Err(FirmwareError::Overlap(17))
    ));
    assert!(matches!(HexImage::parse(data), Err(FirmwareError::NoEof)));
}

#[test]
fn bootloader_envelope_matches_length_and_xmodem_crc() {
    let packed = StagedApplication::pack(b"123456789").unwrap();
    assert_eq!(packed.encoding(), ApplicationEncoding::Raw);
    let mut envelope = packed.to_bytes();
    assert_eq!(&envelope[..6], &[0, 0, 0, 9, 0x31, 0xc3]);
    assert_eq!(
        StagedApplication::parse(&envelope)
            .unwrap()
            .unpack()
            .unwrap(),
        b"123456789"
    );
    envelope[6] ^= 0xff;
    assert!(matches!(
        StagedApplication::parse(&envelope),
        Err(FirmwareError::Checksum { .. })
    ));
}

#[test]
fn staged_envelope_rejects_every_single_bit_error_and_every_truncation() {
    let envelope = StagedApplication::pack(b"123456789").unwrap().to_bytes();
    for len in 0..envelope.len() {
        assert!(StagedApplication::parse(&envelope[..len]).is_err());
    }
    for index in 0..envelope.len() {
        for bit in 0..8 {
            let mut corrupted = envelope.clone();
            corrupted[index] ^= 1 << bit;
            assert!(
                StagedApplication::parse(&corrupted).is_err(),
                "accepted error at byte {index}, bit {bit}"
            );
        }
    }
}

#[test]
fn large_stm_image_uses_heatshrink_staging() {
    let image: Vec<_> = (0..400_123).map(|index| (index % 127) as u8).collect();
    let packed = StagedApplication::pack(&image).unwrap();
    assert_eq!(packed.encoding(), ApplicationEncoding::Heatshrink);
    assert_eq!(packed.to_bytes()[0], 0xcc);
    assert_eq!(
        StagedApplication::parse(&packed.to_bytes())
            .unwrap()
            .unpack()
            .unwrap(),
        image
    );
}

#[test]
fn transfer_declines_stale_acknowledgements_and_does_not_repeat_after_timeout() {
    use controller_core::firmware::{FirmwareTransfer, TransferError, TransferState};
    let mut transfer = FirmwareTransfer::new(&[7; 1000], Some(7)).unwrap();
    assert_eq!(transfer.next_request().unwrap(), [34, 7, 2, 0, 0, 3, 238]);
    transfer.acknowledge(&[2, 1]).unwrap();
    assert_eq!(
        &transfer.next_request().unwrap()[..7],
        &[34, 7, 3, 0, 0, 0, 0]
    );
    assert!(matches!(
        transfer.acknowledge(&[3, 1, 0, 0, 0, 1]),
        Err(TransferError::UnexpectedReply)
    ));
    assert!(matches!(
        transfer.state(),
        TransferState::WaitingForChunk { offset: 0, .. }
    ));
    transfer.acknowledge(&[3, 1, 0, 0, 0, 0]).unwrap();
    assert_eq!(transfer.acknowledged_bytes(), 384);
    transfer.next_request().unwrap();
    assert_eq!(
        transfer.acknowledge(&[3, 1, 0, 0, 0, 0]),
        Err(TransferError::UnexpectedReply)
    );
    assert_eq!(transfer.acknowledged_bytes(), 384);
    transfer.timed_out();
    assert_eq!(transfer.state(), TransferState::Recovery);
    assert!(transfer.next_request().is_none());
}

#[test]
fn transfer_requires_offset_ack_and_covers_the_header_at_erase_boundary() {
    use controller_core::firmware::{FirmwareTransfer, TransferError, TransferState};

    let image = vec![0x31; 128 * 1024];
    assert!(matches!(
        FirmwareTransfer::new(&image, Some(255)),
        Err(FirmwareError::BroadcastTarget)
    ));
    let mut transfer = FirmwareTransfer::new(&image, None).unwrap();
    let erase = transfer.next_request().unwrap();
    assert_eq!(
        u32::from_be_bytes(erase[1..].try_into().unwrap()) as usize,
        transfer.staged_bytes()
    );
    transfer.acknowledge(&[2, 1]).unwrap();
    transfer.next_request().unwrap();
    assert_eq!(
        transfer.acknowledge(&[3, 1]),
        Err(TransferError::UncorrelatedChunkAcknowledgement)
    );
    assert_eq!(transfer.state(), TransferState::Recovery);
    assert_eq!(transfer.acknowledged_bytes(), 0);
    assert!(transfer.acknowledge(&[3, 1, 0, 0, 0, 0]).is_err());
    assert!(transfer.next_request().is_none());
}
