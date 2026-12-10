// SPDX-License-Identifier: GPL-3.0-or-later
// Application staging commands based on VESC Tool's Commands and fwUpload.

use serde::Serialize;

use super::{FirmwareError, StagedApplication, STAGING_CHUNK_SIZE};
use crate::version::FORWARD_CAN_COMMAND;

pub const REBOOT_TO_BOOTLOADER: u8 = 1;
pub const ERASE_APPLICATION: u8 = 2;
pub const WRITE_APPLICATION: u8 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferState {
    ReadyToErase,
    WaitingForErase,
    ReadyToWrite,
    WaitingForChunk { offset: usize, length: usize },
    ReadyToReboot,
    WaitingForReconnect,
    Reconnected,
    Cancelled,
    Recovery,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TransferError {
    #[error("reply does not match the outstanding stage or chunk")]
    UnexpectedReply,
    #[error("the controller did not identify which firmware chunk it acknowledged")]
    UncorrelatedChunkAcknowledgement,
    #[error("controller rejected application staging")]
    ControllerRejected,
    #[error("controller has not entered the reconnect phase")]
    UnexpectedReconnect,
    #[error("controller identity changed after reboot")]
    WrongDevice,
}

pub struct FirmwareTransfer {
    envelope: Vec<u8>,
    erased_size: u32,
    offset: usize,
    target: Option<u8>,
    state: TransferState,
}

impl FirmwareTransfer {
    pub fn new(image: &[u8], target: Option<u8>) -> Result<Self, FirmwareError> {
        if target == Some(255) {
            return Err(FirmwareError::BroadcastTarget);
        }
        let staged = StagedApplication::pack(image)?;
        let envelope = staged.to_bytes();
        // The erase range must include the last byte sent, including the header
        // on raw images ending near a flash sector boundary.
        let erased_size = image.len().max(envelope.len()) as u32;
        Ok(Self {
            envelope,
            erased_size,
            offset: 0,
            target,
            state: TransferState::ReadyToErase,
        })
    }

    pub fn state(&self) -> TransferState {
        self.state
    }
    pub fn staged_bytes(&self) -> usize {
        self.envelope.len()
    }
    pub fn acknowledged_bytes(&self) -> usize {
        self.offset
    }

    /// Hand off one request. Outstanding requests are never silently repeated.
    pub fn next_request(&mut self) -> Option<Vec<u8>> {
        match self.state {
            TransferState::ReadyToErase => {
                self.state = TransferState::WaitingForErase;
                let mut packet = self.command(ERASE_APPLICATION);
                packet.extend(self.erased_size.to_be_bytes());
                Some(packet)
            }
            TransferState::ReadyToWrite => {
                while self.offset < self.envelope.len() {
                    let end = (self.offset + STAGING_CHUNK_SIZE).min(self.envelope.len());
                    let chunk = &self.envelope[self.offset..end];
                    if chunk.iter().all(|byte| *byte == 0xff) {
                        self.offset = end;
                        continue;
                    }
                    self.state = TransferState::WaitingForChunk {
                        offset: self.offset,
                        length: chunk.len(),
                    };
                    let mut packet = self.command(WRITE_APPLICATION);
                    packet.extend((self.offset as u32).to_be_bytes());
                    packet.extend_from_slice(chunk);
                    return Some(packet);
                }
                self.state = TransferState::ReadyToReboot;
                None
            }
            TransferState::ReadyToReboot => {
                self.state = TransferState::WaitingForReconnect;
                Some(self.command(REBOOT_TO_BOOTLOADER))
            }
            _ => None,
        }
    }

    pub fn acknowledge(&mut self, reply: &[u8]) -> Result<(), TransferError> {
        match (self.state, reply) {
            (TransferState::WaitingForErase, [ERASE_APPLICATION, 1]) => {
                self.state = TransferState::ReadyToWrite;
            }
            (TransferState::WaitingForErase, [ERASE_APPLICATION, 0]) => return self.rejected(),
            (
                TransferState::WaitingForChunk { offset, length },
                [WRITE_APPLICATION, success, rest @ ..],
            ) => {
                match rest {
                    [] => {
                        // A delayed legacy reply is indistinguishable from an
                        // ACK for this chunk. Leave the staging area in recovery.
                        self.state = TransferState::Recovery;
                        return Err(TransferError::UncorrelatedChunkAcknowledgement);
                    }
                    [a, b, c, d] if u32::from_be_bytes([*a, *b, *c, *d]) as usize == offset => {}
                    _ => return Err(TransferError::UnexpectedReply),
                }
                if *success != 1 {
                    return self.rejected();
                }
                self.offset = offset + length;
                self.state = TransferState::ReadyToWrite;
            }
            _ => return Err(TransferError::UnexpectedReply),
        }
        Ok(())
    }

    pub fn cancel(&mut self) {
        self.state = match self.state {
            TransferState::ReadyToErase => TransferState::Cancelled,
            TransferState::Cancelled | TransferState::Reconnected => self.state,
            _ => TransferState::Recovery,
        };
    }

    pub fn timed_out(&mut self) {
        if matches!(
            self.state,
            TransferState::WaitingForErase
                | TransferState::WaitingForChunk { .. }
                | TransferState::WaitingForReconnect
        ) {
            self.state = TransferState::Recovery;
        }
    }

    pub fn confirm_reconnect(&mut self, same_device: bool) -> Result<(), TransferError> {
        if self.state != TransferState::WaitingForReconnect {
            return Err(TransferError::UnexpectedReconnect);
        }
        if !same_device {
            self.state = TransferState::Recovery;
            return Err(TransferError::WrongDevice);
        }
        self.state = TransferState::Reconnected;
        Ok(())
    }

    fn command(&self, id: u8) -> Vec<u8> {
        match self.target {
            None => vec![id],
            Some(target) => vec![FORWARD_CAN_COMMAND, target, id],
        }
    }

    fn rejected(&mut self) -> Result<(), TransferError> {
        self.state = TransferState::Recovery;
        Err(TransferError::ControllerRejected)
    }
}
