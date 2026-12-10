type Guidance = {
  checks?: string;
  choices?: Readonly<Record<string, string>>;
};

// Read with the pinned motor and application schema descriptions. Keep board
// ratings and firmware-specific numeric recommendations out of this guidance.
const guidance: Readonly<Record<string, Guidance>> = {
  motor_type: {
    checks: "Match this mode to the connected motor before running motor detection. The modes use different commutation methods and can have different wiring or sensor requirements.",
  },
  m_invert_direction: {
    checks: "This reverses the direction used by motor commands and reported by the controller. Check forward and reverse with the driven mechanism unloaded before use.",
  },
  m_sensor_port_mode: {
    checks: "Choose the mode that matches the installed position sensor and its wiring. A wrong mode or encoder count can cause unreliable rotor position feedback.",
  },
  l_current_max: {
    checks: "This limits current through the motor while driving. Battery Current Max limits current drawn from the pack separately. Check the motor, controller and wiring ratings before increasing either limit.",
  },
  l_current_min: {
    checks: "A more negative value permits more motor braking current. Check the separate battery regeneration limit, and confirm the battery and BMS can accept the returned energy.",
  },
  l_in_current_max: {
    checks: "This limits current drawn from the battery. Use the battery, BMS, wiring and connector discharge ratings to establish the limit for your system.",
  },
  l_in_current_min: {
    checks: "A more negative value permits more current back into the battery. Check the pack and BMS charging limits, including what they accept at full charge or low temperature.",
  },
  l_abs_current_max: {
    checks: "This threshold triggers a fault and cuts motor output when current exceeds it. Treat it as a protective limit. Check the controller's rated limits before increasing it.",
  },
  l_min_vin: {
    checks: "This triggers an undervoltage fault. The Battery Cutoff Start and End settings separately control the gradual reduction in current draw.",
  },
  l_max_vin: {
    checks: "Regenerative braking can raise the voltage at the controller. Check both the controller voltage rating and the pack's ability to accept regenerative current.",
  },
  l_battery_cut_start: {
    checks: "Motoring current starts to taper here and reaches zero at Battery Cutoff End. Use pack-level voltages for the battery and BMS in your system.",
  },
  l_battery_cut_end: {
    checks: "Below this threshold the controller stops drawing motoring current. The value must be at or below Battery Cutoff Start. Regenerative braking can still return energy to the pack.",
  },
  l_max_erpm: {
    checks: "This value is electrical RPM. Divide it by the motor’s pole-pair count for motor shaft RPM, then account for the drivetrain ratio when checking the resulting speed.",
  },
  l_min_erpm: {
    checks: "This value is electrical RPM in reverse. A more negative limit permits a higher reverse speed. Check the resulting speed at the driven mechanism.",
  },
  l_temp_fet_start: {
    checks: "Current begins to taper when the controller’s MOSFET temperature reaches this value. Review MOSFET Temp Cutoff End together with it.",
  },
  l_temp_fet_end: {
    checks: "This ends the thermal taper and triggers the controller overtemperature fault. Use the controller manufacturer’s thermal limits.",
  },
  l_temp_motor_start: {
    checks: "This taper uses the configured motor temperature sensor. Verify the sensor type and its readings before relying on this protection.",
  },
  l_temp_motor_end: {
    checks: "The controller stops allowing motor current at this threshold. Check the sensor configuration and the motor manufacturer’s temperature limit.",
  },
  foc_sensor_mode: {
    checks: "This selects how FOC obtains rotor position. For a physical sensor, check the Sensor Port Mode, wiring and calibration for the installed sensor.",
  },
  foc_motor_r: {
    checks: "Use the per-phase winding resistance expected by the FOC model. A measurement between two motor leads includes two windings in an equivalent wye model.",
  },
  foc_motor_l: {
    checks: "This is the average winding inductance used in the FOC model. Use measurements or motor detection for this motor and review resistance and flux linkage at the same time.",
  },
  foc_motor_flux_linkage: {
    checks: "This is a motor-specific input to the FOC model. Use the measured value for the installed motor and check the unit shown by this schema.",
  },
  controller_id: {
    checks: "Give each controller a unique ID on the CAN bus. A changed ID also changes the address other controllers and tools use to reach this device.",
  },
  can_baud_rate: {
    checks: "All devices on the bus need the same rate. Changing a single controller can interrupt communication until the other devices use the matching rate.",
  },
  timeout_msec: {
    checks: "This controls how long the controller can go without a fresh control input before the timeout behavior takes effect. Review Timeout Brake Current at the same time.",
  },
  timeout_brake_current: {
    checks: "This sets the braking current applied after a command timeout. Verify the resulting stop behavior for your mechanism and battery before relying on it.",
  },
  app_to_use: {
    checks: "Choose the inputs that are wired and intended to control this device. On a multi-controller CAN setup, confirm which controller receives the primary input before changing its app.",
    choices: {
      "No App": "Disable the built-in input app.",
      PPM: "Accept pulse-width commands from a compatible receiver.",
      ADC: "Use analog input signals, such as a wired throttle.",
      UART: "Accept commands from a device connected over UART.",
      "PPM and UART": "Enable both the pulse-width receiver and UART interfaces.",
      "ADC and UART": "Enable analog input and the UART interface.",
      "Nunchuk (I2C, Nyko Kama)": "Use a compatible Nunchuk over I²C.",
      NRF: "Use the NRF radio input app.",
      "Custom User App": "Run the firmware's custom input application when the build provides one.",
      PAS: "Use a pedal-assist sensor as the input.",
      "ADC and PAS": "Enable analog input alongside the pedal-assist sensor.",
    },
  },
};

export const missingParameterDescription = "This firmware schema provides no explanation of what this setting controls.";

export function parameterGuidance(key: string) {
  return Object.hasOwn(guidance, key) ? guidance[key] : undefined;
}
