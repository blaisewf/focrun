// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::custom_config::{CustomSchemaDownload, CustomSchemaError};
use controller_core::read_command::ReadCommand;

#[test]
fn collects_custom_schema_by_index_and_offset() {
    let source = [0x73; 436];
    let mut download = CustomSchemaDownload::new(2);
    let mut chunks = 0;
    while let Some(command @ ReadCommand::CustomSchema { length, offset, .. }) =
        download.next_request()
    {
        let wire = command.request(None);
        assert_eq!(&wire[..2], &[92, 2]);
        let mut reply = vec![92, 2];
        reply.extend((source.len() as u32).to_be_bytes());
        reply.extend(offset.to_be_bytes());
        reply.extend_from_slice(&source[offset as usize..(offset + length) as usize]);
        download.accept(&reply).unwrap();
        chunks += 1;
    }
    assert_eq!(chunks, 3);
    assert_eq!(download.finish().unwrap(), source);
}

#[test]
fn rejects_stale_chunks_and_invalid_request_bounds() {
    let mut download = CustomSchemaDownload::new(0);
    let reply = [92, 0, 0, 0, 0, 10, 0, 0, 0, 1, 0];
    assert_eq!(download.accept(&reply), Err(CustomSchemaError::WrongChunk));
    assert!(!ReadCommand::CustomSchema {
        index: 0,
        length: 1,
        offset: u32::MAX
    }
    .is_valid());
}
