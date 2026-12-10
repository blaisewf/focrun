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
