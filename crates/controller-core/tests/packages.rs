// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::lisp::{source_imports, LispImport, LispSource};
use controller_core::package::{pack_device_qml, unpack_device_qml, Package, PackageField};

#[test]
fn package_keeps_unknown_fields_and_payloads() {
    let fields = [
        ("name", b"Local app".as_slice()),
        ("future", b"\x01\0\x93"),
        ("qmlFile", b"Item {}"),
        ("qmlIsFullscreen", b"\x01"),
    ];
    let package = Package::from_fields(
        fields
            .into_iter()
            .map(|(name, data)| PackageField {
                name: name.into(),
                data: data.to_vec(),
            })
            .collect(),
    )
    .unwrap();
    let result = Package::from_bytes(&package.to_bytes().unwrap()).unwrap();
    assert_eq!(result, package);
    assert_eq!(result.summary().name, Some("Local app"));
    assert!(result.summary().has_qml && result.summary().fullscreen);
}

#[test]
fn device_qml_envelope_uses_upstream_prefix_and_checks_integrity() {
    let mut packed = pack_device_qml("import QtQuick 2.15\nItem {}", true).unwrap();
    let (fullscreen, text) = unpack_device_qml(&packed).unwrap();
    assert!(fullscreen);
    assert_eq!(
        text,
        "import Vedder.vesc.vescinterface 1.0;import \"qrc:/mobile\";import QtQuick 2.15\nItem {}"
    );
    packed[6] ^= 0x80;
    assert!(unpack_device_qml(&packed).is_err());
}

#[test]
fn lisp_import_offsets_are_relative_to_source_and_aligned() {
    let bundle = LispSource {
        source: "(+ 1 2)".into(),
        imports: vec![
            LispImport {
                tag: "x".into(),
                data: vec![0, 1, 0],
            },
            LispImport {
                tag: "wave".into(),
                data: vec![9],
            },
        ],
    };
    let wire = bundle.to_bytes().unwrap();
    assert_eq!(&wire[..12], b"\0\0(+ 1 2)\0\0\x02");
    assert_eq!(u32::from_be_bytes(wire[14..18].try_into().unwrap()), 36);
    assert_eq!(u32::from_be_bytes(wire[27..31].try_into().unwrap()), 40);
    assert_eq!(LispSource::from_bytes(&wire).unwrap(), bundle);
    assert_eq!(LispSource::from_bytes(&wire[2..]).unwrap(), bundle);
    assert!(LispSource::from_bytes(&wire[..wire.len() - 1]).is_err());
}

#[test]
fn lisp_loader_lists_file_and_package_imports() {
    let imports = source_imports("; comment\n  ( import \"sound.wav\" 'data)\n(import \"pkg::foo@app.vescpkg\" 'helper) (print 1)\n").unwrap();
    assert_eq!(imports[0].line, 2);
    assert_eq!(imports[0].tag, "data");
    assert_eq!(imports[1].path, "pkg::foo@app.vescpkg");
    assert!(source_imports("(import \"foo\")").is_err());
}
