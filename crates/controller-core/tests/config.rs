// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::Write;
use std::path::Path;

use controller_core::config::{
    ConfigError, ConfigKind, ConfigWritePlan, Configuration, GroupItem, Schema, Value,
    WritePlanError,
};

const CUSTOM: &str = include_str!("fixtures/custom_schema.xml");
const CATALOG: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../resources/schemas");

#[test]
fn loads_and_round_trips_every_bundled_schema() {
    let mut assets = Vec::new();
    collect_assets(Path::new(CATALOG), &mut assets);
    assert_eq!(assets.len(), 76);
    for path in assets {
        let source = std::fs::read(&path).unwrap();
        let schema = Schema::from_qt_compressed(&source)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        assert!(!schema.parameters().is_empty());
        let wire = schema
            .encode_config(&Configuration::defaults(&schema))
            .unwrap();
        let read_back = schema.decode_config(&wire).unwrap();
        assert_eq!(
            schema.encode_config(&read_back).unwrap(),
            wire,
            "{}",
            path.display()
        );
    }
}

fn collect_assets(path: &Path, result: &mut Vec<std::path::PathBuf>) {
    for entry in path.read_dir().unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect_assets(&path, result);
        } else if path.extension().is_some_and(|ext| ext == "qz") {
            result.push(path);
        }
    }
}

#[test]
fn preserves_groups_and_original_wire_order() {
    let schema = Schema::from_xml(CUSTOM).unwrap();
    assert_eq!(schema.parameters()[0].key, "notes");
    assert_eq!(schema.wire_order()[0], "inputs");
    assert_eq!(
        schema.groups()[0].subgroups[0].items[1],
        GroupItem::Separator("General".into())
    );
    assert_eq!(
        schema.parameter("threshold").unwrap().description,
        "<p>Current threshold</p>"
    );
    let bytes = schema
        .encode_config(&Configuration::defaults(&schema))
        .unwrap();
    let expected = [
        129, 1, b'M', b'o', b't', b'o', b'r', b' ', 0xc2, 0xb5, b' ', b'&', b' ', b's', b'p', b'e',
        b'e', b'd', 0, 0xff, 0xff, 0xff, 0x76, 1, 0x3d, 0xcc, 0xcc, 0xcd, 0xff, 0xff, 0xff, 0xfc,
        0xff, 0xff, 0xff, 0xff, 0, 0x8a,
    ];
    assert_eq!(&bytes[4..], &expected);
}

#[test]
fn configuration_xml_applies_an_overlay_and_preserves_extension_text() {
    let schema = Schema::from_xml(CUSTOM).unwrap();
    let baseline = Configuration::defaults(&schema);
    let draft = baseline.overlay_xml(&schema, ConfigKind::Custom,
        "<CustomConfiguration><ConfigVersion>3</ConfigVersion><label>New &amp; &lt;escaped&gt;</label><future>keep&#13;me</future></CustomConfiguration>").unwrap();
    assert_eq!(baseline.diff(&draft, &schema)[0].key, "label");
    assert_eq!(draft.value("gain"), baseline.value("gain"));
    assert_eq!(draft.unrecognized_xml()["future"], "keep\rme");
    let output = draft.to_xml(&schema, ConfigKind::Custom);
    assert!(output.contains("<ConfigVersion>3</ConfigVersion>"));
    assert_eq!(
        baseline
            .overlay_xml(&schema, ConfigKind::Custom, &output)
            .unwrap(),
        draft
    );
    assert!(baseline
        .overlay_xml(&schema, ConfigKind::Motor, &output)
        .is_err());
}

#[test]
fn rejects_invalid_mutations_and_malformed_wire() {
    let schema = Schema::from_xml(CUSTOM).unwrap();
    let mut draft = Configuration::defaults(&schema);
    assert!(draft
        .set(&schema, "threshold", Value::Decimal(120.0))
        .is_err());
    assert!(draft.set(&schema, "mode", Value::Choice(-1)).is_err());
    assert!(draft
        .set(&schema, "label", Value::Text("\0".into()))
        .is_err());
    draft
        .set(&schema, "threshold", Value::Decimal(-5.0))
        .unwrap();
    let mut wire = schema.encode_config(&draft).unwrap();
    assert!(schema.decode_config(&wire[..wire.len() - 1]).is_err());
    wire.push(0);
    assert!(matches!(
        schema.decode_config(&wire),
        Err(ConfigError::TrailingBytes(1))
    ));
    wire[0] ^= 0xff;
    assert!(matches!(
        schema.decode_config(&wire),
        Err(ConfigError::Signature { .. })
    ));
}

#[test]
fn custom_schema_decompression_checks_length_checksum_and_trailing_bytes() {
    let mut compressor = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    compressor.write_all(CUSTOM.as_bytes()).unwrap();
    let mut compressed = (CUSTOM.len() as u32).to_be_bytes().to_vec();
    compressed.extend(compressor.finish().unwrap());
    assert_eq!(
        Schema::from_qt_compressed(&compressed).unwrap().signature(),
        Schema::from_xml(CUSTOM).unwrap().signature()
    );
    compressed.push(0);
    assert!(matches!(
        Schema::from_qt_compressed(&compressed),
        Err(ConfigError::Compression)
    ));
    compressed.pop();
    compressed[3] ^= 1;
    assert!(matches!(
        Schema::from_qt_compressed(&compressed),
        Err(ConfigError::Compression)
    ));
    assert!(matches!(
        Schema::from_qt_compressed(&[0xff; 5]),
        Err(ConfigError::XmlTooLarge)
    ));
    assert!(Schema::from_xml("<!DOCTYPE ConfigParams [<!ENTITY x 'test'>]><ConfigParams><Params>&x;</Params></ConfigParams>").is_err());
}

#[test]
fn write_plan_preserves_exact_wire_bytes_for_unedited_fields() {
    let schema = Schema::from_xml(CUSTOM).unwrap();
    let mut wire = schema
        .encode_config(&Configuration::defaults(&schema))
        .unwrap();
    let gain_bits = 0.1f32.to_be_bytes();
    let gain = wire
        .windows(4)
        .position(|bytes| bytes == gain_bits)
        .unwrap();
    wire[gain..gain + 4].copy_from_slice(&(-0.0f32).to_be_bytes());
    let mut draft = schema.decode_config(&wire).unwrap();
    assert!(matches!(
        ConfigWritePlan::new(&schema, ConfigKind::Motor, &wire, &draft),
        Err(WritePlanError::NoChange)
    ));

    draft
        .set(&schema, "threshold", Value::Decimal(-5.0))
        .unwrap();
    let plan = ConfigWritePlan::new(&schema, ConfigKind::Motor, &wire, &draft).unwrap();
    assert!(matches!(
        plan.request(Some(255)),
        Err(WritePlanError::BroadcastTarget)
    ));
    let packet = plan.request(None).unwrap();
    assert_eq!(&packet[gain + 1..gain + 5], &(-0.0f32).to_be_bytes());
    assert_eq!(
        schema
            .decode_config(&packet[1..])
            .unwrap()
            .value("threshold"),
        Some(&Value::Decimal(-5.0))
    );
}

#[test]
fn write_plan_validates_quantized_values_and_frame_size() {
    let schema = Schema::from_xml(
        &CUSTOM
            .replace(
                "<minDouble>-10</minDouble>",
                "<minDouble>-10</minDouble><maxDouble>0.006</maxDouble>",
            )
            .replace("<maxLen>32</maxLen>", "<maxLen>20000</maxLen>"),
    )
    .unwrap();
    let wire = schema
        .encode_config(&Configuration::defaults(&schema))
        .unwrap();
    let baseline = schema.decode_config(&wire).unwrap();
    let mut draft = baseline.clone();
    draft
        .set(&schema, "threshold", Value::Decimal(0.006))
        .unwrap();
    assert!(matches!(
        ConfigWritePlan::new(&schema, ConfigKind::Motor, &wire, &draft),
        Err(WritePlanError::Configuration(ConfigError::Parameter { key, .. })) if key == "threshold"
    ));
    let mut draft = baseline;
    draft
        .set(&schema, "label", Value::Text("x".repeat(10_000)))
        .unwrap();
    assert!(matches!(
        ConfigWritePlan::new(&schema, ConfigKind::Motor, &wire, &draft),
        Err(WritePlanError::FrameSize)
    ));
}
