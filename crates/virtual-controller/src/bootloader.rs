// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::firmware::{
    StagedApplication, BOOTLOADER_FLASH_OFFSET, ERASE_APPLICATION, ERASE_APPLICATION_ALL_CAN,
    ERASE_BOOTLOADER, ERASE_BOOTLOADER_ALL_CAN, MAX_IMAGE_BYTES, REBOOT_ALL_CAN,
    REBOOT_TO_BOOTLOADER, STAGING_CHUNK_SIZE, STAGING_HEADER_BYTES, WRITE_APPLICATION,
    WRITE_APPLICATION_ALL_CAN,
};
use controller_core::frame::encode;

#[derive(Debug, Default)]
pub(crate) struct SimBootloader {
    staging: Vec<u8>,
    bootloader_staging: Vec<u8>,
    booted: Option<Vec<u8>>,
    bootloader_written: bool,
}

impl SimBootloader {
    pub fn booted(&self) -> Option<&[u8]> {
        self.booted.as_deref()
    }

    pub fn receive(&mut self, id: u8, payload: &[u8]) -> Option<Vec<u8>> {
        match (id, payload) {
            (ERASE_APPLICATION | ERASE_APPLICATION_ALL_CAN, [a, b, c, d]) => {
                let size = u32::from_be_bytes([*a, *b, *c, *d]) as usize;
                if !(1..=MAX_IMAGE_BYTES + STAGING_HEADER_BYTES).contains(&size) {
                    return encode(&[ERASE_APPLICATION, 0]).ok();
                }
                self.staging = vec![0xff; size];
                self.booted = None;
                encode(&[ERASE_APPLICATION, 1]).ok()
            }
            (ERASE_BOOTLOADER | ERASE_BOOTLOADER_ALL_CAN, []) => {
                self.bootloader_staging = vec![0xff; 64 * 1024];
                self.bootloader_written = false;
                encode(&[ERASE_BOOTLOADER, 1]).ok()
            }
            (WRITE_APPLICATION | WRITE_APPLICATION_ALL_CAN, [a, b, c, d, chunk @ ..]) => {
                let offset = u32::from_be_bytes([*a, *b, *c, *d]);
                let success = if offset >= BOOTLOADER_FLASH_OFFSET {
                    self.write_bootloader((offset - BOOTLOADER_FLASH_OFFSET) as usize, chunk)
                } else {
                    self.write(offset as usize, chunk)
                };
                encode(&[WRITE_APPLICATION, u8::from(success), *a, *b, *c, *d]).ok()
            }
            (REBOOT_TO_BOOTLOADER | REBOOT_ALL_CAN, []) => {
                self.booted = self.verify();
                None
            }
            _ => None,
        }
    }

    fn write_bootloader(&mut self, offset: usize, chunk: &[u8]) -> bool {
        if chunk.is_empty() || chunk.len() > STAGING_CHUNK_SIZE {
            return false;
        }
        let Some(end) = offset.checked_add(chunk.len()) else {
            return false;
        };
        let Some(region) = self.bootloader_staging.get_mut(offset..end) else {
            return false;
        };
        region.copy_from_slice(chunk);
        self.bootloader_written = true;
        true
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
