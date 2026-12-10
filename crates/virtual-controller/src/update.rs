// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::firmware::{FirmwareError, FirmwareTransfer, TransferError, TransferState};
use controller_core::frame::{encode, Decoder, InvalidLength};
use controller_core::read_command::ReadCommand;

use crate::{ProfileError, VirtualController};

#[derive(Debug, thiserror::Error)]
pub enum SimulationError {
    #[error(transparent)]
    Profile(#[from] ProfileError),
    #[error(transparent)]
    Image(#[from] FirmwareError),
    #[error(transparent)]
    Frame(#[from] InvalidLength),
    #[error(transparent)]
    Transfer(#[from] TransferError),
    #[error("virtual controller did not reply in the {0:?} phase")]
    NoReply(TransferState),
    #[error("virtual controller did not verify the staged image")]
    ImageMismatch,
}

#[derive(Debug)]
pub struct UpdateSimulation {
    pub verified_bytes: usize,
    pub staging_bytes: usize,
    pub chunk_requests: usize,
}

pub fn simulate_update(
    image: &[u8],
    target: Option<u8>,
) -> Result<UpdateSimulation, SimulationError> {
    let mut device = VirtualController::demo()?;
    let mut transfer = FirmwareTransfer::new(image, target)?;
    let identity_request = ReadCommand::FirmwareVersion.request(target);
    let initial_identity = exchange(&mut device, &identity_request)?
        .ok_or(SimulationError::NoReply(transfer.state()))?;
    let mut chunks = 0;
    while let Some(request) = transfer.next_request() {
        let reply = exchange(&mut device, &request)?;
        if matches!(transfer.state(), TransferState::WaitingForChunk { .. }) {
            chunks += 1;
        }
        let Some(reply) = reply else {
            let state = transfer.state();
            transfer.timed_out();
            return Err(SimulationError::NoReply(state));
        };
        transfer.acknowledge(&reply)?;
    }
    let request = transfer
        .next_request()
        .ok_or(SimulationError::NoReply(transfer.state()))?;
    exchange(&mut device, &request)?;
    let reconnected = exchange(&mut device, &identity_request)?;
    transfer.confirm_reconnect(reconnected.as_ref() == Some(&initial_identity))?;
    if device.installed_simulated_image(target) != Some(image) {
        return Err(SimulationError::ImageMismatch);
    }
    Ok(UpdateSimulation {
        verified_bytes: image.len(),
        staging_bytes: transfer.staged_bytes(),
        chunk_requests: chunks,
    })
}

fn exchange(
    device: &mut VirtualController,
    request: &[u8],
) -> Result<Option<Vec<u8>>, InvalidLength> {
    let request = encode(request)?;
    let mut decoder = Decoder::default();
    let mut reply = None;
    for chunk in request.chunks(19) {
        device.receive(chunk, |bytes| {
            decoder.push(bytes, |frame| reply = Some(frame.to_vec()))
        });
    }
    Ok(reply)
}
