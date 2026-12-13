---
title: LispBM, Packages & QML
description: Edit and deploy LispBM scripts with live REPL metrics, package .vescpkg bundles, and preview device QML interfaces inside a sandboxed runner.
section: Studio Workbench App
order: 8
---

## LispBM Scripting & Live REPL

Controller Studio provides a complete LispBM workflow for firmware `6.00+`:

- **Editor & Import Bundling**: Write LispBM source with `@import` directives (including local files and `pkg::TAG@FILE` package imports). Studio resolves and bundles imports identically to upstream VESC Tool.
- **Upload, Start & Stop**: Erase and upload chunked bundles (`COMM_LISP_ERASE_CODE` / `COMM_LISP_WRITE_CODE`) and toggle execution with `COMM_LISP_SET_RUNNING`.
- **Interactive REPL & Live Stats**: Evaluate expressions (`COMM_LISP_REPL_CMD`), stream `COMM_LISP_PRINT` output, and monitor live VM CPU %, heap %, memory %, stack %, and variable bindings (`COMM_LISP_GET_STATS`).

## VESC Packages (`.vescpkg`)

- **Inspect**: Drop any `.vescpkg` archive into **Packages** (or run `cs pkg info`) to view its metadata, Markdown description, LispBM payload, QML UI source, and icons.
- **Install & Uninstall**: Deploy packaged LispBM and QML application slots cleanly to the connected controller with pre-install compatibility checks.
- **Build**: Package local QML descriptors (`pkgdesc.qml`) into standard Qt-compressed `.vescpkg` archives using the optional local evaluator (`cs pkg build`).

## Sandboxed QML UI Runner

Controllers and `.vescpkg` archives can advertise custom hardware or application QML interfaces (`COMM_QMLUI_READ_HW` / `COMM_QMLUI_READ_APP`):

- Controller Studio decodes Qt-compressed QML slots directly in Rust and renders supported UI primitives inside a **static-safe sandboxed runner** (no `eval` or arbitrary host code execution), bound to live controller telemetry and commands.
- Export raw QML source from any device slot at any time from the Workbench or via `cs qml read`.
