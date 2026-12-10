// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::log::{Log, LogFormat, LogPoint};

#[test]
fn realtime_csv_preserves_midnight_and_skips_malformed_rows() {
    let log = Log::from_csv("\u{feff}ms_today;input_voltage;erpm;\r\n86399900;52.4;100;\r\ninvalid;0;0;\r\n100;52.8;200;\r\n").unwrap();
    let summary = log.summary();
    assert_eq!(summary.format, LogFormat::Realtime);
    assert_eq!(summary.samples, 2);
    assert_eq!(summary.invalid_rows, 1);
    assert_eq!(summary.duration_seconds, Some(0.2));
    assert_eq!(
        log.series("erpm", 10).unwrap(),
        [
            LogPoint {
                elapsed: 0.,
                value: 100.
            },
            LogPoint {
                elapsed: 0.2,
                value: 200.
            }
        ]
    );
}

#[test]
fn logger_csv_carries_missing_cells_forward_and_keeps_extrema() {
    let log = Log::from_csv("t:Time:s:2:0:1;cur:Current:A:2:1:0;v:Voltage:V:2:0:0\n0;0;51\n1;3;\n2;-10;49\n3;5;\n4;0;51\n").unwrap();
    assert_eq!(log.summary().format, LogFormat::Controller);
    assert_eq!(log.summary().duration_seconds, Some(4.));
    assert_eq!(
        log.series("cur", 2).unwrap(),
        [
            LogPoint {
                elapsed: 2.,
                value: -10.
            },
            LogPoint {
                elapsed: 3.,
                value: 5.
            }
        ]
    );
    assert_eq!(log.last_value("cur").unwrap(), Some(0.));
    assert_eq!(log.series("v", 10).unwrap()[1].value, 51.);
}
