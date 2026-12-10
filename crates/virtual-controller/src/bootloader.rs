// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::firmware::{
    StagedApplication, ERASE_APPLICATION, MAX_IMAGE_BYTES, REBOOT_TO_BOOTLOADER,
    STAGING_CHUNK_SIZE, STAGING_HEADER_BYTES, WRITE_APPLICATION,
};
use controller_core::frame::encode;

#[derive(Debug, Default)]
pub(crate) struct SimBootloader {
    staging: Vec<u8>,
    booted: Option<Vec<u8>>,
}

impl SimBootloader {
    pub fn booted(&self) -> Option<&[u8]> {
        self.booted.as_deref()
    }

    pub fn receive(&mut self, id: u8, payload: &[u8]) -> Option<Vec<u8>> {
        match (id, payload) {
            (ERASE_APPLICATION, [a, b, c, d]) => {
                let size = u32::from_be_bytes([*a, *b, *c, *d]) as usize;
                if !(1..=MAX_IMAGE_BYTES + STAGING_HEADER_BYTES).contains(&size) {
                    return encode(&[id, 0]).ok();
                }
                self.staging = vec![0xff; size];
                self.booted = None;
                encode(&[id, 1]).ok()
            }
            (WRITE_APPLICATION, [a, b, c, d, chunk @ ..]) => {
                let offset = u32::from_be_bytes([*a, *b, *c, *d]) as usize;
                let success = self.write(offset, chunk);
                encode(&[id, u8::from(success), *a, *b, *c, *d]).ok()
            }
            (REBOOT_TO_BOOTLOADER, []) => {
                self.booted = self.verify();
                None
            }
            _ => None,
        }
    }

    fn write(&mut self, offset: usize, chunk: &[u8]) -> bool {
        if chunk.is_empty() || chunk.len() > STAGING_CHUNK_SIZE {
            return false;
        }
        let Some(end) = offset.checked_add(chunk.len()) else {
            return false;
        };
        let Some(region) = self.staging.get_mut(offset..end) else {
            return false;
        };
        if !region
            .iter()
            .zip(chunk)
            .all(|(&old, &new)| new & old == new)
        {
            return false;
        }
        region.copy_from_slice(chunk);
        true
    }

    fn verify(&self) -> Option<Vec<u8>> {
        let ([_, a, b, c], _) = self.staging.split_first_chunk()?;
        let size = u32::from_be_bytes([0, *a, *b, *c]) as usize;
        let envelope =
            StagedApplication::parse(self.staging.get(..size + STAGING_HEADER_BYTES)?).ok()?;
        envelope.unpack().ok()
    }
}
