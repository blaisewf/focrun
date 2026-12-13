// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{self, Write};
use std::path::Path;

use controller_core::lisp::{source_imports, LispImport, LispSource};
use controller_core::package::{Package, PackageField};

use super::CommandResult;

pub(super) fn package_info(path: &Path) -> CommandResult {
    let package = Package::from_bytes(&std::fs::read(path)?)?;
    let mut output = io::stdout().lock();
    serde_json::to_writer_pretty(&mut output, &package.summary())?;
    writeln!(output)?;
    Ok(())
}

pub(super) fn pack_lisp(input: &Path, output: &Path) -> CommandResult {
    let bytes = read_lisp_bundle(input, None)?;
    create_output(output, &bytes)?;
    Ok(())
}

pub(super) fn read_lisp_bundle(
    input: &Path,
    root: Option<&Path>,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let source = String::from_utf8(read_asset(input)?)?;
    let parent = input.parent().unwrap_or_else(|| Path::new("."));
    let mut imports = Vec::new();
    for entry in source_imports(&source)? {
        let (file, package_tag) = if let Some(import) = entry.path.strip_prefix("pkg::") {
            let (tag, file) = import.split_once('@').ok_or("expected pkg::TAG@FILE")?;
            (file, Some(Some(tag)))
        } else if let Some(file) = entry.path.strip_prefix("pkg@") {
            (file, Some(None))
        } else {
            (entry.path.as_str(), None)
        };
        let mut path = parent.join(file);
        if let Some(root) = root {
            path = confined_path(root, &path)?;
        } else if !path.is_file() {
            path = file.into();
        }
        let bytes = read_asset(&path).map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("import {} on line {}: {error}", path.display(), entry.line),
            )
        })?;
        let data = match package_tag {
            None => bytes,
            Some(tag) => {
                let package = Package::from_bytes(&bytes)?;
                let payload = package
                    .field("lispData")
                    .ok_or("package has no LispBM source")?;
                let bundle = LispSource::from_bytes(payload)?;
                if let Some(tag) = tag {
                    bundle
                        .imports
                        .into_iter()
                        .find(|import| import.tag == tag)
                        .ok_or("LispBM import tag was absent in the package")?
                        .data
                } else {
                    bundle.source.into_bytes()
                }
            }
        };
        imports.push(LispImport {
            tag: entry.tag,
            data,
        });
    }
    Ok(LispSource { source, imports }.to_bytes()?)
}

pub(super) fn build_package(descriptor: &Path, output: &Path) -> CommandResult {
    let descriptor = descriptor.canonicalize()?;
    let root = descriptor
        .parent()
        .ok_or("descriptor needs a parent directory")?;
    let evaluator = std::env::var_os("QML_DESCRIPTOR_EVALUATOR")
        .unwrap_or_else(|| "tools/qml-host/evaluate".into());
    let result = std::process::Command::new(evaluator)
        .arg(&descriptor)
        .output()
        .map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("could not run the Qt descriptor evaluator: {error}"),
            )
        })?;
    if !result.status.success() {
        return Err(format!(
            "QML descriptor evaluation failed: {}",
            String::from_utf8_lossy(&result.stderr)
        )
        .into());
    }
    let metadata: serde_json::Value = serde_json::from_slice(&result.stdout)?;
    let mut fields = Vec::new();
    let name = metadata["pkgName"]
        .as_str()
        .filter(|name| !name.is_empty())
        .ok_or("descriptor has no package name")?;
    push_field(&mut fields, "name", name.as_bytes().to_vec());
    if let Some(path) = package_asset(root, &metadata, "pkgDescriptionMd")? {
        let markdown = String::from_utf8(read_asset(&path)?)?;
        let parser = pulldown_cmark::Parser::new_ext(
            &markdown,
            pulldown_cmark::Options::ENABLE_TABLES | pulldown_cmark::Options::ENABLE_STRIKETHROUGH,
        )
        .map(|event| match event {
            pulldown_cmark::Event::Html(value) | pulldown_cmark::Event::InlineHtml(value) => {
                pulldown_cmark::Event::Text(value)
            }
            event => event,
        });
        let mut html = String::new();
        pulldown_cmark::html::push_html(&mut html, parser);
        push_field(&mut fields, "description", html.into_bytes());
        push_field(&mut fields, "description_md", markdown.into_bytes());
    }
    if let Some(path) = package_asset(root, &metadata, "pkgLisp")? {
        push_field(
            &mut fields,
            "lispData",
            read_lisp_bundle(&path, Some(root))?,
        );
    }
    if let Some(path) = package_asset(root, &metadata, "pkgQml")? {
        push_field(&mut fields, "qmlFile", read_asset(&path)?);
    }
    push_field(&mut fields, "pkgDescQml", read_asset(&descriptor)?);
    for name in ["icon", "iconLight"] {
        if let Some(path) = package_asset(root, &metadata, name)? {
            push_field(&mut fields, name, read_asset(&path)?);
        }
    }
    push_field(
        &mut fields,
        "qmlIsFullscreen",
        vec![u8::from(
            metadata["pkgQmlIsFullscreen"].as_bool().unwrap_or(false),
        )],
    );
    create_output(output, &Package::from_fields(fields)?.to_bytes()?)?;
    Ok(())
}

fn package_asset(
    root: &Path,
    metadata: &serde_json::Value,
    key: &str,
) -> io::Result<Option<std::path::PathBuf>> {
    metadata[key]
        .as_str()
        .filter(|path| !path.is_empty())
        .map(|path| confined_path(root, &root.join(path)))
        .transpose()
}

fn confined_path(root: &Path, path: &Path) -> io::Result<std::path::PathBuf> {
    let real = path.canonicalize()?;
    if !real.starts_with(root) || !real.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "package asset must be a regular file inside the descriptor directory: {}",
                path.display()
            ),
        ));
    }
    Ok(real)
}

fn read_asset(path: &Path) -> io::Result<Vec<u8>> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    let metadata = path.metadata()?;
    if metadata.len() > LIMIT || !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "package asset must be a regular file up to 32 MiB: {}",
                path.display()
            ),
        ));
    }
    std::fs::read(path)
}

fn push_field(fields: &mut Vec<PackageField>, name: &str, data: Vec<u8>) {
    if !data.is_empty() {
        fields.push(PackageField {
            name: name.into(),
            data,
        });
    }
}

pub(super) fn create_output(path: &Path, bytes: &[u8]) -> io::Result<()> {
    std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)?
        .write_all(bytes)
}
