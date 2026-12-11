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

#[test]
fn playback_uses_original_samples_even_when_the_plot_downsamples() {
    use controller_core::log::{LogCursor, LogError};

    let log =
        Log::from_csv("t:Time:s:3:0:1;cur:Current:A:2:1:0\n0;8\n0.1;2\n0.4;10\n0.8;11\n").unwrap();
    assert!(log
        .series("cur", 2)
        .unwrap()
        .iter()
        .all(|point| point.elapsed != 0.4));
    assert_eq!(
        log.sample_at("cur", 0.2).unwrap(),
        Some(LogCursor {
            index: 2,
            elapsed: 0.4,
            value: Some(2.)
        })
    );
    assert_eq!(log.sample_at("cur", 0.0).unwrap().unwrap().index, 0);
    assert_eq!(log.sample_at("cur", 100.).unwrap().unwrap().index, 3);
    assert_eq!(
        log.sample_at("cur", f64::NAN),
        Err(LogError::InvalidPosition)
    );
}

#[test]
fn playback_handles_midnight_and_untimed_logs() {
    let log = Log::from_csv("ms_today;erpm\n86399900;20\n0;40\n100;60\n").unwrap();
    let cursor = log.sample_at("erpm", 0.15).unwrap().unwrap();
    assert_eq!(cursor.elapsed, 0.2);
    assert_eq!(cursor.value, Some(60.));

    let log = Log::from_csv("rpm:Speed:eRPM:0:0:0;v:Voltage:V:2:0:0\n300;50\n500;51\n").unwrap();
    assert_eq!(log.summary().duration_seconds, None);
    let cursor = log.sample_at("rpm", 1.).unwrap().unwrap();
    assert_eq!(cursor.index, 1);
    assert_eq!(cursor.value, Some(500.));
    let empty = Log::from_csv("ms_today;erpm\n").unwrap();
    assert_eq!(empty.sample_at("erpm", 0.), Ok(None));
}

#[test]
fn windows_downsample_only_original_rows_inside_the_bounds() {
    use controller_core::log::LogError;

    let log =
        Log::from_csv("t:Time:s:3:0:1;cur:Current:A:2:1:0\n0;8\n0.1;2\n0.4;10\n0.6;5\n0.8;11\n")
            .unwrap();
    let window = log.window("cur", 8, 0.2, 0.7).unwrap().unwrap();
    assert_eq!((window.start, window.end), (0.4, 0.6));
    assert_eq!(window.latest, Some(-3.));
    assert_eq!(
        window
            .points
            .iter()
            .map(|point| point.value)
            .collect::<Vec<_>>(),
        [2., -3.]
    );
    assert_eq!(log.window("cur", 2, 0.11, 0.39), Ok(None));
    assert_eq!(log.window("cur", 2, 1., 0.), Err(LogError::InvalidRange));

    let untimed = Log::from_csv("v:Voltage:V:2:0:0;i:Current:A:2:0:0\n50;1\n51;2\n52;3\n").unwrap();
    assert_eq!(
        untimed.window("i", 8, 1., 1.).unwrap().unwrap().latest,
        Some(2.)
    );
    assert_eq!(untimed.window("i", 8, -3., -1.), Ok(None));
}
