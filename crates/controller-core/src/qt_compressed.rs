// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::Write;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum QtCompressionError {
    #[error("declared content size exceeds {0} bytes")]
    TooLarge(usize),
    #[error("invalid Qt length-prefixed zlib stream")]
    Invalid,
}

pub fn decompress(bytes: &[u8], limit: usize) -> Result<Vec<u8>, QtCompressionError> {
    let (length, compressed) = bytes
        .split_first_chunk()
        .ok_or(QtCompressionError::Invalid)?;
    let length = u32::from_be_bytes(*length) as usize;
    if length > limit {
        return Err(QtCompressionError::TooLarge(limit));
    }
    if bytes == [0, 0, 0, 0] {
        return Ok(Vec::new());
    }
    let mut output = vec![0; length + 1];
    let mut decoder = flate2::Decompress::new(true);
    let status = decoder
        .decompress(compressed, &mut output, flate2::FlushDecompress::Finish)
        .map_err(|_| QtCompressionError::Invalid)?;
    if status != flate2::Status::StreamEnd
        || decoder.total_out() != length as u64
        || decoder.total_in() != compressed.len() as u64
    {
        return Err(QtCompressionError::Invalid);
    }
    output.truncate(length);
    Ok(output)
}

pub fn compress(data: &[u8]) -> Result<Vec<u8>, QtCompressionError> {
    let length =
        u32::try_from(data.len()).map_err(|_| QtCompressionError::TooLarge(u32::MAX as usize))?;
    let header = length.to_be_bytes().to_vec();
    if length == 0 {
        return Ok(header);
    }
    let mut encoder = flate2::write::ZlibEncoder::new(header, flate2::Compression::best());
    encoder
        .write_all(data)
        .map_err(|_| QtCompressionError::Invalid)?;
    encoder.finish().map_err(|_| QtCompressionError::Invalid)
}
