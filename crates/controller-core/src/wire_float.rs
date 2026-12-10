// SPDX-License-Identifier: GPL-3.0-or-later
// VESC float32_auto compatibility, based on firmware util/buffer.c.
// Copyright Benjamin Vedder and contributors.

pub(crate) fn auto_float_bits(value: f64) -> Option<u32> {
    if value.abs() < 1.5e-38 {
        return Some(0);
    }
    let value = value as f32;
    value.is_finite().then_some(value.to_bits())
}

pub(crate) fn auto_float_value(bits: u32) -> Option<f64> {
    let exponent = (bits >> 23) & 0xff;
    let magnitude = bits & 0x7fff_ffff;
    if exponent == 0 && magnitude != 0 {
        // Upstream reconstructs the implicit leading bit even at exponent zero.
        let sign = if bits & 0x8000_0000 == 0 { 1. } else { -1. };
        let fraction = 0.5 + f64::from(magnitude) / 16_777_216.;
        return Some(f64::from((sign * fraction * 2f64.powi(-126)) as f32));
    }
    let value = f32::from_bits(bits);
    value.is_finite().then_some(f64::from(value))
}
