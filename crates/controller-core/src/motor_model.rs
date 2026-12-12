// SPDX-License-Identifier: GPL-3.0-or-later
// PMSM/FOC electromechanical motor comparison matching VESC Tool pagemotorcomparison.cpp.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MotorSpec {
    pub kv_rpm_per_v: f64,
    pub resistance_mohm: f64,
    pub max_current_a: f64,
    pub voltage_v: f64,
    pub gear_ratio: f64,
    pub wheel_diameter_mm: f64,
    pub motor_count: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MotorComparisonPoint {
    pub speed_kmh: f64,
    pub motor_rpm: f64,
    pub torque_nm: f64,
    pub wheel_force_n: f64,
    pub shaft_power_w: f64,
    pub copper_loss_w: f64,
    pub efficiency_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MotorComparisonSummary {
    pub no_load_rpm: f64,
    pub top_speed_kmh: f64,
    pub peak_torque_nm: f64,
    pub peak_wheel_force_n: f64,
    pub peak_power_w: f64,
    pub max_efficiency_pct: f64,
    pub curve: Vec<MotorComparisonPoint>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum MotorModelError {
    #[error("all motor specification fields must be positive finite numbers")]
    InvalidSpec,
}

pub fn model_motor(
    spec: &MotorSpec,
    steps: usize,
) -> Result<MotorComparisonSummary, MotorModelError> {
    if !spec.kv_rpm_per_v.is_finite()
        || spec.kv_rpm_per_v <= 0.0
        || !spec.resistance_mohm.is_finite()
        || spec.resistance_mohm <= 0.0
        || !spec.max_current_a.is_finite()
        || spec.max_current_a <= 0.0
        || !spec.voltage_v.is_finite()
        || spec.voltage_v <= 0.0
        || !spec.gear_ratio.is_finite()
        || spec.gear_ratio <= 0.0
        || !spec.wheel_diameter_mm.is_finite()
        || spec.wheel_diameter_mm <= 0.0
        || spec.motor_count == 0
    {
        return Err(MotorModelError::InvalidSpec);
    }

    let count = steps.clamp(8, 128);
    let kt = 60.0 / (2.0 * PI * spec.kv_rpm_per_v); // Nm / A (phase-to-shaft constant)
    let r_ohm = spec.resistance_mohm / 1000.0;
    let wheel_radius_m = (spec.wheel_diameter_mm / 1000.0) / 2.0;
    let no_load_rpm = spec.kv_rpm_per_v * spec.voltage_v;
    let motors = f64::from(spec.motor_count);

    let mut curve = Vec::with_capacity(count + 1);
    let mut peak_torque_nm = 0.0_f64;
    let mut peak_wheel_force_n = 0.0_f64;
    let mut peak_power_w = 0.0_f64;
    let mut max_efficiency_pct = 0.0_f64;

    for i in 0..=count {
        let frac = i as f64 / count as f64;
        let motor_rpm = no_load_rpm * frac;
        let omega = motor_rpm * 2.0 * PI / 60.0;
        let back_emf = motor_rpm / spec.kv_rpm_per_v;
        // Available current limited by both phase resistance headroom and controller current limit
        let current_a =
            ((spec.voltage_v - back_emf).max(0.0) / (1.5 * r_ohm)).min(spec.max_current_a);
        let torque_nm = kt * current_a * motors;
        let shaft_power_w = torque_nm * omega;
        let copper_loss_w = 1.5 * current_a * current_a * r_ohm * motors;
        let elec_power_w = shaft_power_w + copper_loss_w;
        let efficiency_pct = if elec_power_w > 1e-6 {
            (shaft_power_w / elec_power_w * 100.0).clamp(0.0, 100.0)
        } else {
            0.0
        };
        let wheel_rpm = motor_rpm / spec.gear_ratio;
        let speed_m_s = (wheel_rpm / 60.0) * (2.0 * PI * wheel_radius_m);
        let speed_kmh = speed_m_s * 3.6;
        let wheel_force_n = (torque_nm * spec.gear_ratio) / wheel_radius_m;

        peak_torque_nm = peak_torque_nm.max(torque_nm);
        peak_wheel_force_n = peak_wheel_force_n.max(wheel_force_n);
        peak_power_w = peak_power_w.max(shaft_power_w);
        max_efficiency_pct = max_efficiency_pct.max(efficiency_pct);

        curve.push(MotorComparisonPoint {
            speed_kmh,
            motor_rpm,
            torque_nm,
            wheel_force_n,
            shaft_power_w,
            copper_loss_w,
            efficiency_pct,
        });
    }

    let top_speed_kmh = curve.last().map(|p| p.speed_kmh).unwrap_or(0.0);
    Ok(MotorComparisonSummary {
        no_load_rpm,
        top_speed_kmh,
        peak_torque_nm,
        peak_wheel_force_n,
        peak_power_w,
        max_efficiency_pct,
        curve,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_pmsm_torque_power_and_efficiency_curves() {
        let spec = MotorSpec {
            kv_rpm_per_v: 190.0,
            resistance_mohm: 35.0,
            max_current_a: 60.0,
            voltage_v: 44.4,
            gear_ratio: 2.5,
            wheel_diameter_mm: 90.0,
            motor_count: 2,
        };
        let summary = model_motor(&spec, 40).unwrap();
        assert!(summary.top_speed_kmh > 50.0);
        assert!(summary.peak_power_w > 2000.0);
        assert!(summary.max_efficiency_pct > 85.0);
        assert_eq!(summary.curve.len(), 41);
    }
}
