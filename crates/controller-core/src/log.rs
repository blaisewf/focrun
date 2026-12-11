// SPDX-License-Identifier: GPL-3.0-or-later
// CSV layouts based on VESC Tool's realtime and controller log readers.

use std::collections::BTreeSet;

use serde::Serialize;

const MAX_COLUMNS: usize = 512;
const MAX_CELLS: usize = 12_000_000;
const MILLIS_PER_DAY: f64 = 86_400_000.0;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LogError {
    #[error("CSV log has no supported header")]
    Header,
    #[error("CSV log contains too many fields")]
    TooManyFields,
    #[error("CSV log contains too many numeric cells")]
    TooManyCells,
    #[error("unknown log field {0:?}")]
    Field(String),
    #[error("the log position must be finite")]
    InvalidPosition,
    #[error("the log range must have finite bounds with the start at or before the end")]
    InvalidRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LogFormat {
    Realtime,
    Controller,
}

#[derive(Debug, Serialize)]
pub struct LogColumn {
    pub key: String,
    pub name: String,
    pub unit: String,
    pub precision: Option<f64>,
    pub relative_to_first: bool,
    pub timestamp: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct LogPoint {
    pub elapsed: f64,
    pub value: f64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct LogCursor {
    pub index: usize,
    pub elapsed: f64,
    pub value: Option<f64>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct LogWindow {
    pub start: f64,
    pub end: f64,
    pub points: Vec<LogPoint>,
    pub latest: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct LogSummary<'a> {
    pub format: LogFormat,
    pub columns: &'a [LogColumn],
    pub samples: usize,
    pub invalid_rows: usize,
    pub duration_seconds: Option<f64>,
}

pub struct Log {
    format: LogFormat,
    columns: Vec<LogColumn>,
    values: Vec<Vec<f64>>,
    elapsed: Option<Vec<f64>>,
    invalid_rows: usize,
}

impl Log {
    pub fn from_csv(text: &str) -> Result<Self, LogError> {
        let mut lines = text
            .trim_start_matches('\u{feff}')
            .lines()
            .filter(|line| !line.trim().is_empty());
        let header = lines.next().ok_or(LogError::Header)?;
        let delimiter = if header.contains(';') { ';' } else { ',' };
        let raw: Vec<_> = cells(header, delimiter).collect();
        if raw.len() < 2 {
            return Err(LogError::Header);
        }
        if raw.len() > MAX_COLUMNS {
            return Err(LogError::TooManyFields);
        }
        let format = if raw[0].contains(':') && delimiter == ';' {
            LogFormat::Controller
        } else {
            LogFormat::Realtime
        };
        let mut unique = BTreeSet::new();
        let columns = raw
            .iter()
            .map(|name| {
                let column = match format {
                    LogFormat::Realtime => realtime_column(name.trim()),
                    LogFormat::Controller => controller_column(name.trim()),
                };
                if column.key.is_empty() || !unique.insert(column.key.clone()) {
                    return Err(LogError::Header);
                }
                Ok(column)
            })
            .collect::<Result<Vec<_>, _>>()?;
        if format == LogFormat::Realtime && columns[0].key != "ms_today" {
            return Err(LogError::Header);
        }

        let mut values = (0..columns.len()).map(|_| Vec::new()).collect::<Vec<_>>();
        let mut previous = vec![0.0; columns.len()];
        let mut invalid_rows = 0;
        let mut row = Vec::with_capacity(columns.len());
        for data in lines {
            let data = data.trim_end();
            let count = data.split(delimiter).count();
            let data = if count == columns.len() + 1 {
                data.strip_suffix(delimiter).unwrap_or(data)
            } else {
                data
            };
            if data.split(delimiter).count() != columns.len() {
                invalid_rows += 1;
                continue;
            }
            if (values[0].len() + 1) * columns.len() > MAX_CELLS {
                return Err(LogError::TooManyCells);
            }
            row.clear();
            for (index, text) in data.split(delimiter).enumerate() {
                let text = text.trim();
                let value = if text.is_empty() {
                    if format == LogFormat::Controller {
                        previous[index]
                    } else {
                        f64::NAN
                    }
                } else if let Some(value) =
                    text.parse::<f64>().ok().filter(|number| number.is_finite())
                {
                    value
                } else {
                    break;
                };
                row.push(value);
            }
            if row.len() != columns.len() {
                invalid_rows += 1;
                continue;
            }
            for (index, &value) in row.iter().enumerate() {
                values[index].push(value);
                previous[index] = value;
            }
        }
        let elapsed = columns
            .iter()
            .position(|column| column.timestamp)
            .and_then(|index| timestamps(&values[index], &columns[index], format));
        Ok(Self {
            format,
            columns,
            values,
            elapsed,
            invalid_rows,
        })
    }

    pub fn summary(&self) -> LogSummary<'_> {
        LogSummary {
            format: self.format,
            columns: &self.columns,
            samples: self.values[0].len(),
            invalid_rows: self.invalid_rows,
            duration_seconds: self.elapsed.as_ref().and_then(|time| time.last().copied()),
        }
    }

    /// Downsample by keeping both extrema per bucket in their original order.
    /// Elapsed coordinates are seconds when a valid timestamp column exists,
    /// otherwise they are zero-based sample indices.
    pub fn series(&self, key: &str, max_points: usize) -> Result<Vec<LogPoint>, LogError> {
        let index = self.column_index(key)?;
        Ok(self.downsample(index, 0..self.values[index].len(), max_points))
    }

    /// Select original rows inside the requested bounds, then downsample them.
    pub fn window(
        &self,
        key: &str,
        max_points: usize,
        start: f64,
        end: f64,
    ) -> Result<Option<LogWindow>, LogError> {
        if !start.is_finite() || !end.is_finite() || start > end {
            return Err(LogError::InvalidRange);
        }
        let column = self.column_index(key)?;
        let len = self.values[column].len();
        let rows = match &self.elapsed {
            Some(times) => {
                times.partition_point(|time| *time < start)
                    ..times.partition_point(|time| *time <= end)
            }
            None if end >= 0. => {
                (start.ceil() as usize).min(len)..(end.floor() as usize).saturating_add(1).min(len)
            }
            None => 0..0,
        };
        if rows.is_empty() {
            return Ok(None);
        }
        Ok(Some(LogWindow {
            start: self.position_of(rows.start),
            end: self.position_of(rows.end - 1),
            latest: self.last_in(column, &self.values[column][rows.clone()]),
            points: self.downsample(column, rows, max_points),
        }))
    }

    fn downsample(
        &self,
        index: usize,
        rows: std::ops::Range<usize>,
        max_points: usize,
    ) -> Vec<LogPoint> {
        let first = rows.start;
        let values = &self.values[index][rows];
        let reference = self.series_reference(index);
        let bucket_count = (max_points.clamp(2, 8192) / 2).max(1);
        let bucket_size = values.len().div_ceil(bucket_count).max(1);
        let mut result = Vec::new();
        for (bucket, chunk) in values.chunks(bucket_size).enumerate() {
            let mut low: Option<(usize, f64)> = None;
            let mut high: Option<(usize, f64)> = None;
            for (index, value) in chunk
                .iter()
                .copied()
                .enumerate()
                .filter(|(_, value)| value.is_finite())
            {
                if low.is_none_or(|(_, current)| value < current) {
                    low = Some((index, value));
                }
                if high.is_none_or(|(_, current)| value >= current) {
                    high = Some((index, value));
                }
            }
            if let (Some(low), Some(high)) = (low, high) {
                let picks = if low.0 <= high.0 {
                    [low, high]
                } else {
                    [high, low]
                };
                let count = if low.0 == high.0 { 1 } else { 2 };
                for (offset, value) in picks.into_iter().take(count) {
                    let elapsed = self.position_of(first + bucket * bucket_size + offset);
                    result.push(LogPoint {
                        elapsed,
                        value: value - reference,
                    });
                }
            }
        }
        result
    }

    /// Match the Tool's playback cursor by choosing the first row at or after
    /// the requested time. Untimed logs use zero-based row indices.
    pub fn sample_at(&self, key: &str, position: f64) -> Result<Option<LogCursor>, LogError> {
        if !position.is_finite() {
            return Err(LogError::InvalidPosition);
        }
        let column = self.column_index(key)?;
        let values = &self.values[column];
        if values.is_empty() {
            return Ok(None);
        }
        let index = self
            .elapsed
            .as_ref()
            .map_or_else(
                || position.ceil() as usize,
                |times| times.partition_point(|time| *time < position),
            )
            .min(values.len() - 1);
        let value = values[index] - self.series_reference(column);
        Ok(Some(LogCursor {
            index,
            elapsed: self.position_of(index),
            value: value.is_finite().then_some(value),
        }))
    }

    pub fn last_value(&self, key: &str) -> Result<Option<f64>, LogError> {
        let index = self.column_index(key)?;
        Ok(self.last_in(index, &self.values[index]))
    }

    fn position_of(&self, index: usize) -> f64 {
        self.elapsed
            .as_ref()
            .map_or(index as f64, |times| times[index])
    }

    fn last_in(&self, index: usize, values: &[f64]) -> Option<f64> {
        let reference = self.series_reference(index);
        values
            .iter()
            .rev()
            .copied()
            .find(|value| value.is_finite())
            .map(|value| value - reference)
            .filter(|value| value.is_finite())
    }

    fn column_index(&self, key: &str) -> Result<usize, LogError> {
        self.columns
            .iter()
            .position(|column| column.key == key)
            .ok_or_else(|| LogError::Field(key.into()))
    }

    fn series_reference(&self, index: usize) -> f64 {
        if self.columns[index].relative_to_first {
            self.values[index]
                .iter()
                .copied()
                .find(|value| value.is_finite())
                .unwrap_or_default()
        } else {
            0.
        }
    }
}

fn cells(line: &str, delimiter: char) -> impl Iterator<Item = &str> {
    let line = line.trim_end();
    line.strip_suffix(delimiter)
        .unwrap_or(line)
        .split(delimiter)
}

fn realtime_column(key: &str) -> LogColumn {
    let (name, unit) = match key {
        "ms_today" => ("Time of day", "ms"),
        "input_voltage" => ("Input voltage", "V"),
        "erpm" => ("Electrical speed", "eRPM"),
        "current_motor" => ("Motor current", "A"),
        "current_in" => ("Input current", "A"),
        "temp_motor" => ("Motor temperature", "°C"),
        "temp_mos_max" => ("FET temperature", "°C"),
        "temp_mos_1" => ("FET temperature 1", "°C"),
        "temp_mos_2" => ("FET temperature 2", "°C"),
        "temp_mos_3" => ("FET temperature 3", "°C"),
        "d_axis_current" => ("D-axis current", "A"),
        "q_axis_current" => ("Q-axis current", "A"),
        "duty_cycle" => ("Duty cycle", ""),
        "amp_hours_used" => ("Amp-hours consumed", "Ah"),
        "amp_hours_charged" => ("Amp-hours charged", "Ah"),
        "watt_hours_used" => ("Watt-hours consumed", "Wh"),
        "watt_hours_charged" => ("Watt-hours charged", "Wh"),
        "tachometer" => ("Signed tachometer count", ""),
        "tachometer_abs" => ("Absolute tachometer count", ""),
        "encoder_position" => ("Encoder position", "°"),
        "fault_code" => ("Motor fault code", ""),
        "vesc_id" => ("Controller ID", ""),
        "d_axis_voltage" => ("D-axis voltage", "V"),
        "q_axis_voltage" => ("Q-axis voltage", "V"),
        "speed_meters_per_sec" => ("Vehicle speed", "m/s"),
        "gnss_lat" => ("Latitude", "°"),
        "gnss_lon" => ("Longitude", "°"),
        _ => (key, ""),
    };
    LogColumn {
        key: key.into(),
        name: name.into(),
        unit: unit.into(),
        precision: None,
        relative_to_first: false,
        timestamp: key == "ms_today",
    }
}

fn controller_column(text: &str) -> LogColumn {
    let mut fields = text.split(':');
    let key = fields.next().unwrap_or_default();
    LogColumn {
        key: key.into(),
        name: fields
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or(key)
            .into(),
        unit: fields.next().unwrap_or_default().into(),
        precision: fields
            .next()
            .and_then(|text| text.parse::<f64>().ok())
            .filter(|value| value.is_finite()),
        relative_to_first: fields.next() == Some("1"),
        timestamp: fields.next() == Some("1"),
    }
}

fn timestamps(values: &[f64], column: &LogColumn, format: LogFormat) -> Option<Vec<f64>> {
    let mut previous = *values.first()?;
    let first = previous;
    let mut cycle = 0.;
    let ms = matches!(column.unit.as_str(), "ms" | "milliseconds");
    let scale = if ms { 0.001 } else { 1. };
    let mut times = Vec::with_capacity(values.len());
    for &value in values {
        if !value.is_finite() {
            return None;
        }
        if value < previous {
            if format != LogFormat::Realtime || previous - value < MILLIS_PER_DAY / 2. {
                return None;
            }
            cycle += MILLIS_PER_DAY;
        }
        let time = (value + cycle - first) * scale;
        if !time.is_finite() {
            return None;
        }
        times.push(time);
        previous = value;
    }
    Some(times)
}
