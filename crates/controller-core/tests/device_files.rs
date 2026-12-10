// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::device_files::{DeviceFileError, DirectoryListing, FileDownload};

#[test]
fn validates_command_and_only_advances_a_directory_cursor_after_a_complete_page() {
    let mut list = DirectoryListing::new("/logs".into()).unwrap();
    assert_eq!(
        list.next_request().unwrap().request(Some(7)),
        b"\x22\x07\x8c/logs\0\0"
    );
    let entry = b"\0\0\0\0\x04ride.csv\0";
    let mut page = b"\x8c\x01".to_vec();
    page.extend(entry);
    assert_eq!(list.accept(&page).unwrap()[0].size, 4);
    let next = list.next_request().unwrap();
    assert_eq!(next.request(None), b"\x8c/logs\0ride.csv\0");
    assert_eq!(list.accept(&page), Err(DeviceFileError::DirectoryStalled));
    assert_eq!(
        list.accept(b"\x8c\x01"),
        Err(DeviceFileError::DirectoryStalled)
    );
    assert_eq!(list.next_request(), Some(next));
    assert!(list.accept(b"\x8c\0").unwrap().is_empty());
    assert!(list.next_request().is_none());
    assert!(DirectoryListing::new("logs".into()).is_err());
    assert!(DirectoryListing::new("/./logs".into()).is_err());
}

#[test]
fn validates_file_size_offset_and_progress_before_accepting_data() {
    let mut download = FileDownload::new("/logs/ride.csv".into(), 5, 64).unwrap();
    let first = download.next_request().unwrap();
    assert_eq!(first.request(None), b"\x8d/logs/ride.csv\0\0\0\0\0");
    assert_eq!(
        download.accept(b"\x8d\0\0\0\0\0\0\0\x06abcdef"),
        Err(DeviceFileError::SizeChanged)
    );
    assert_eq!(
        download.accept(b"\x8d\0\0\0\0\0\0\0\x05"),
        Err(DeviceFileError::InvalidChunk)
    );
    assert_eq!(download.next_request(), Some(first));
    assert_eq!(
        download.accept(b"\x8d\0\0\0\0\0\0\0\x05abc").unwrap(),
        b"abc"
    );
    let next = download.next_request().unwrap();
    let wrong = b"\x8d\0\0\0\x01\0\0\0\x05de";
    assert!(next.reply_body(wrong).is_none());
    assert_eq!(download.accept(wrong), Err(DeviceFileError::WrongOffset));
    assert_eq!(
        download.accept(b"\x8d\0\0\0\x03\0\0\0\x05def"),
        Err(DeviceFileError::InvalidChunk)
    );
    assert_eq!(
        download.accept(b"\x8d\0\0\0\x03\0\0\0\x05de").unwrap(),
        b"de"
    );
    assert!(download.next_request().is_none());
}

#[test]
fn emits_upstream_file_mutation_payloads_and_checks_exact_acknowledgements() {
    use controller_core::device_files::FileMutation;

    // VESC Tool commands.cpp: fileWrite, fileMkdir, fileRemove and their reply cases.
    let write = FileMutation::Write {
        path: "/logs/track.bin",
        offset: 384,
        total: 387,
        data: b"\0\xffx",
    };
    assert_eq!(
        write.request().unwrap(),
        b"\x8e/logs/track.bin\0\0\0\x01\x80\0\0\x01\x83\0\xffx"
    );
    assert_eq!(write.accept(b"\x8e\0\0\x01\x80\x01"), Ok(()));
    assert_eq!(
        write.accept(b"\x8e\0\0\x01\x80\0"),
        Err(DeviceFileError::Rejected)
    );
    assert_eq!(
        write.accept(b"\x8e\0\0\0\0\x01"),
        Err(DeviceFileError::WrongOffset)
    );
    assert_eq!(
        write.accept(b"\x8f\x01"),
        Err(DeviceFileError::WrongCommand)
    );
    assert!(write.accept(b"\x8e\0\0\x01\x80").is_err());
    assert!(write.accept(b"\x8e\0\0\x01\x80\x02").is_err());

    let mkdir = FileMutation::CreateDirectory("/logs/2026");
    assert_eq!(mkdir.request().unwrap(), b"\x8f/logs/2026\0");
    assert_eq!(mkdir.accept(b"\x8f\x01"), Ok(()));
    assert!(mkdir.accept(b"\x8f\x01\0").is_err());
    let remove = FileMutation::Remove("/logs/2026");
    assert_eq!(remove.request().unwrap(), b"\x90/logs/2026\0");
    assert_eq!(remove.accept(b"\x90\x01"), Ok(()));
}

#[test]
fn checks_mutation_paths_and_bounds_before_encoding() {
    use controller_core::device_files::{FileMutation, FILE_WRITE_CHUNK_BYTES};

    for invalid in ["/", "/../file", "/log\0name", "relative"] {
        assert_eq!(
            FileMutation::Remove(invalid).request(),
            Err(DeviceFileError::InvalidPath)
        );
    }
    for (offset, total, data) in [
        (u32::MAX, 1, &b"x"[..]),
        (1, 1, &b"x"[..]),
        (0, 1, &b""[..]),
        (
            0,
            FILE_WRITE_CHUNK_BYTES as u32 + 1,
            &[0; FILE_WRITE_CHUNK_BYTES + 1][..],
        ),
    ] {
        assert_eq!(
            FileMutation::Write {
                path: "/a",
                offset,
                total,
                data
            }
            .request(),
            Err(DeviceFileError::InvalidChunk)
        );
    }
    assert_eq!(
        FileMutation::Write {
            path: "/a",
            offset: 0,
            total: 0,
            data: b""
        }
        .request()
        .unwrap(),
        b"\x8e/a\0\0\0\0\0\0\0\0\0"
    );
}
