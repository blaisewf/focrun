// SPDX-License-Identifier: GPL-3.0-or-later
// Wire formats match VESC firmware comm/commands.c and VESC Tool pages/pagesampleddata.cpp.
// Copyright Benjamin Vedder and contributors.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::version::FORWARD_CAN_COMMAND;
use crate::wire_float::auto_float_value;

pub const SAMPLE_PRINT: u8 = 19;
pub const MAX_SAMPLE_COUNT: u16 = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum DebugSamplingMode {
    Off = 0,
    Now = 1,
    Start = 2,
    StartTx = 3,
    StartNow = 4,
    SendLastSamples = 5,
    SendSingleSample = 6,
}

impl DebugSamplingMode {
    pub const fn from_wire(byte: u8) -> Option<Self> {
        match byte {
            0 => Some(Self::Off),
            1 => Some(Self::Now),
            2 => Some(Self::Start),
            3 => Some(Self::StartTx),
            4 => Some(Self::StartNow),
            5 => Some(Self::SendLastSamples),
            6 => Some(Self::SendSingleSample),
            _ => None,
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SampleError {
    #[error("expected a sampled data reply")]
    WrongCommand,
    #[error("truncated sampled data field {0}")]
    Truncated(&'static str),
    #[error("non-finite sampled data field {0}")]
    NonFinite(&'static str),
    #[error("sample count must be between 1 and {MAX_SAMPLE_COUNT}")]
    InvalidCount,
    #[error("decimation must be at least 1")]
    InvalidDecimation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampledPoint {
    pub index: Option<i16>,
    pub curr1_a: f64,
    pub curr2_a: f64,
    pub curr3_a: f64,
    pub ph1_v: f64,
    pub ph2_v: f64,
    pub ph3_v: f64,
    pub vzero_v: f64,
    pub curr_tot_a: f64,
    pub f_sw_hz: f64,
    pub status: i8,
    pub phase: i8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumBin {
    pub frequency_hz: f64,
    pub magnitude: f64,
}

pub fn encode_sample_request(
    mode: DebugSamplingMode,
    samples: u16,
    decimation: u8,
    raw: bool,
    can_id: Option<u8>,
) -> Result<Vec<u8>, SampleError> {
    if mode != DebugSamplingMode::Off && (samples == 0 || samples > MAX_SAMPLE_COUNT) {
        return Err(SampleError::InvalidCount);
    }
    if decimation == 0 {
        return Err(SampleError::InvalidDecimation);
    }
    let mut bytes = match can_id {
        None => vec![SAMPLE_PRINT],
        Some(node) => vec![FORWARD_CAN_COMMAND, node, SAMPLE_PRINT],
    };
    bytes.push(mode as u8);
    bytes.extend(samples.to_be_bytes());
    bytes.push(decimation);
    if raw {
        bytes.push(1);
    }
    Ok(bytes)
}

pub fn parse_sample(payload: &[u8]) -> Result<SampledPoint, SampleError> {
    let mut body = payload
        .strip_prefix(&[SAMPLE_PRINT])
        .ok_or(SampleError::WrongCommand)?;

    let index = if body.len() >= 44 {
        let (head, rest) = body
            .split_first_chunk::<2>()
            .ok_or(SampleError::Truncated("index"))?;
        body = rest;
        Some(i16::from_be_bytes(*head))
    } else {
        None
    };

    let curr1_a = read_auto(&mut body, "curr1")?;
    let curr2_a = read_auto(&mut body, "curr2")?;
    let curr3_a = if body.len() >= 30 {
        read_auto(&mut body, "curr3")?
    } else {
        -(curr1_a + curr2_a)
    };
    let ph1_v = read_auto(&mut body, "ph1")?;
    let ph2_v = read_auto(&mut body, "ph2")?;
    let ph3_v = read_auto(&mut body, "ph3")?;
    let vzero_v = read_auto(&mut body, "vzero")?;
    let curr_tot_a = read_auto(&mut body, "curr_tot")?;
    let f_sw_hz = read_auto(&mut body, "f_sw")?;
    let status = read_i8(&mut body, "status")?;
    let phase = read_i8(&mut body, "phase")?;

    Ok(SampledPoint {
        index,
        curr1_a,
        curr2_a,
        curr3_a,
        ph1_v,
        ph2_v,
        ph3_v,
        vzero_v,
        curr_tot_a,
        f_sw_hz,
        status,
        phase,
    })
}

/// Compute single-sided Hann-windowed FFT magnitude spectrum using pure-Rust radix-2 Cooley-Tukey.
pub fn compute_spectrum(samples: &[f64], sample_rate_hz: f64) -> Vec<SpectrumBin> {
    if samples.len() < 4 || !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Vec::new();
    }
    let n = samples.len().next_power_of_two().min(4096);
    let used = samples.len().min(n);
    let mean = samples[..used].iter().sum::<f64>() / used as f64;

    let mut re = vec![0.0; n];
    let mut im = vec![0.0; n];
    let mut window_sum = 0.0;
    for i in 0..used {
        let w = if used > 1 {
            0.5 * (1.0 - (2.0 * PI * i as f64 / (used - 1) as f64).cos())
        } else {
            1.0
        };
        window_sum += w;
        re[i] = (samples[i] - mean) * w;
    }
    if window_sum <= 0.0 {
        return Vec::new();
    }

    // Bit-reversal permutation
    let bits = n.trailing_zeros();
    for i in 0..n {
        let j = i.reverse_bits() >> (usize::BITS - bits);
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    // Iterative Cooley-Tukey FFT
    let mut len = 2;
    while len <= n {
        let half = len / 2;
        let angle = -2.0 * PI / len as f64;
        let w_len_re = angle.cos();
        let w_len_im = angle.sin();
        for start in (0..n).step_by(len) {
            let mut w_re = 1.0;
            let mut w_im = 0.0;
            for k in 0..half {
                let u_re = re[start + k];
                let u_im = im[start + k];
                let v_re = re[start + k + half] * w_re - im[start + k + half] * w_im;
                let v_im = re[start + k + half] * w_im + im[start + k + half] * w_re;
                re[start + k] = u_re + v_re;
                im[start + k] = u_im + v_im;
                re[start + k + half] = u_re - v_re;
                im[start + k + half] = u_im - v_im;
                let next_re = w_re * w_len_re - w_im * w_len_im;
                w_im = w_re * w_len_im + w_im * w_len_re;
                w_re = next_re;
            }
        }
        len <<= 1;
    }

    let half_n = n / 2;
    (0..=half_n)
        .map(|k| {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
            let scale = if k == 0 || k == half_n { 1.0 } else { 2.0 };
            SpectrumBin {
                frequency_hz: k as f64 * sample_rate_hz / n as f64,
                magnitude: mag * scale / window_sum,
            }
        })
        .collect()
}

/// Zero-phase-centered FIR low-pass filter matching VESC Tool's DigitalFiltering::generateFirFilter.
pub fn fir_lowpass(
    samples: &[f64],
    normalized_cutoff: f64,
    taps: usize,
    hamming: bool,
) -> Vec<f64> {
    if samples.is_empty() || taps <= 1 || !(0.0001..0.5).contains(&normalized_cutoff) {
        return samples.to_vec();
    }
    let m = taps.min(256);
    let half = (m - 1) as f64 / 2.0;
    let mut kernel = Vec::with_capacity(m);
    let mut sum = 0.0;
    for i in 0..m {
        let x = i as f64 - half;
        let sinc = if x.abs() < 1e-12 {
            2.0 * normalized_cutoff
        } else {
            (2.0 * PI * normalized_cutoff * x).sin() / (PI * x)
        };
        let win = if hamming {
            0.54 - 0.46 * (2.0 * PI * i as f64 / (m - 1) as f64).cos()
        } else {
            1.0
        };
        let coeff = sinc * win;
        sum += coeff;
        kernel.push(coeff);
    }
    if sum.abs() > 1e-12 {
        for c in &mut kernel {
            *c /= sum;
        }
    }
    let pad = m / 2;
    (0..samples.len())
        .map(|i| {
            let mut acc = 0.0;
            for (k, &c) in kernel.iter().enumerate() {
                let idx = (i + k).saturating_sub(pad).min(samples.len() - 1);
                acc += samples[idx] * c;
            }
            acc
        })
        .collect()
}

fn read_auto(body: &mut &[u8], name: &'static str) -> Result<f64, SampleError> {
    let (chunk, rest) = body
        .split_first_chunk::<4>()
        .ok_or(SampleError::Truncated(name))?;
    *body = rest;
    auto_float_value(u32::from_be_bytes(*chunk)).ok_or(SampleError::NonFinite(name))
}

fn read_i8(body: &mut &[u8], name: &'static str) -> Result<i8, SampleError> {
    let (&byte, rest) = body.split_first().ok_or(SampleError::Truncated(name))?;
    *body = rest;
    Ok(byte as i8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_indexed_and_legacy_sampled_data_packets() {
        let mut indexed = vec![SAMPLE_PRINT];
        indexed.extend(5i16.to_be_bytes());
        for value in [10.0f32, -4.0, -6.0, 24.0, 12.0, 6.0, 14.0, 12.5, 20000.0] {
            indexed.extend(value.to_be_bytes());
        }
        indexed.extend([1u8, 3u8]);
        // Firmware mc_interface.c appends a trailing int32 sample index (total 44 body bytes).
        indexed.extend(5i32.to_be_bytes());
        let parsed = parse_sample(&indexed).unwrap();
        assert_eq!(parsed.index, Some(5));
        assert!((parsed.curr1_a - 10.0).abs() < 1e-4);
        assert!((parsed.curr3_a - (-6.0)).abs() < 1e-4);
        assert!((parsed.f_sw_hz - 20000.0).abs() < 1e-2);
        assert_eq!(parsed.status, 1);
        assert_eq!(parsed.phase, 3);

        // Legacy packet without index or curr3 (34 bytes after command ID)
        let mut legacy = vec![SAMPLE_PRINT];
        for value in [3.0f32, 4.0, 10.0, 11.0, 12.0, 11.0, 5.0, 25000.0] {
            legacy.extend(value.to_be_bytes());
        }
        legacy.extend([0u8, 2u8]);
        let parsed_legacy = parse_sample(&legacy).unwrap();
        assert_eq!(parsed_legacy.index, None);
        assert!((parsed_legacy.curr3_a - (-7.0)).abs() < 1e-4);
    }

    #[test]
    fn fft_identifies_pure_sine_wave_frequency() {
        let fs = 1000.0;
        let freq = 125.0;
        let samples: Vec<f64> = (0..256)
            .map(|i| 4.0 * (2.0 * PI * freq * i as f64 / fs).sin())
            .collect();
        let bins = compute_spectrum(&samples, fs);
        let peak = bins
            .iter()
            .max_by(|a, b| a.magnitude.total_cmp(&b.magnitude))
            .unwrap();
        assert!((peak.frequency_hz - freq).abs() < 5.0);
        assert!((peak.magnitude - 4.0).abs() < 0.2);
    }

    #[test]
    fn fir_filter_attenuates_high_frequency_noise() {
        let signal: Vec<f64> = (0..128)
            .map(|i| if i % 2 == 0 { 1.0 } else { -1.0 })
            .collect();
        let filtered = fir_lowpass(&signal, 0.1, 15, true);
        let max_abs = filtered[16..112]
            .iter()
            .map(|v| v.abs())
            .fold(0.0f64, f64::max);
        assert!(max_abs < 0.1);
    }
}
