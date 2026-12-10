// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{self, BufRead, Write};

use controller_core::config::{ConfigKind, Configuration, Schema};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut lines = io::stdin().lock().lines();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    while let Some(schema_path) = lines.next().transpose()? {
        let values_path = lines.next().transpose()?.ok_or("missing values path")?;
        let schema = Schema::from_xml(&std::fs::read_to_string(&schema_path)?)
            .map_err(|error| format!("{schema_path}: {error}"))?;
        let mut values = Configuration::defaults(&schema);
        if !values_path.is_empty() {
            values = values.overlay_xml(
                &schema,
                ConfigKind::Motor,
                &std::fs::read_to_string(values_path)?,
            )?;
        }
        let data = schema.encode_config(&values)?;
        let read_back = schema.decode_config(&data)?;
        if schema.encode_config(&read_back)? != data {
            return Err(format!("wire round-trip changed bytes for {schema_path}").into());
        }
        for byte in data {
            write!(stdout, "{byte:02x}")?;
        }
        writeln!(stdout)?;
    }
    Ok(())
}
