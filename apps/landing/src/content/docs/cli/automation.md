---
title: Scripting & Fleet Automation
description: Automate dual-ESC backups, dry-run configuration audits, telemetry logging, and CI bootloader verification with focrun and jq.
section: Command Line (focrun)
order: 11
---

Because `focrun` emits clean JSON/XML and returns deterministic exit codes, it fits cleanly into shell scripts, production bench jigs, and CI pipelines.

## Back up an entire dual-drive board (local + all CAN ESCs)

```sh
#!/usr/bin/env bash
set -euo pipefail

TARGET="/dev/ttyACM0"
SCHEMA="resources/schemas/6.06/parameters_mcconf.xml.qz"
OUT_DIR="backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT_DIR"

# Back up local controller
focrun fw "$TARGET" --json > "$OUT_DIR/local-fw.json"
focrun config read "$TARGET" motor "$SCHEMA" > "$OUT_DIR/local-motor.xml"

# Discover and back up every CAN peer
for node in $(focrun scan "$TARGET" | jq -r '.[]'); do
  focrun fw "$TARGET" --can "$node" --json > "$OUT_DIR/can-${node}-fw.json"
  focrun config read "$TARGET" motor "$SCHEMA" --can "$node" > "$OUT_DIR/can-${node}-motor.xml"
done

echo "Saved backups to $OUT_DIR"
```

## Safe staged config rollout with dry-run review

Create a minimal overlay XML containing only the fields you want to change (every other parameter on the controller stays untouched):

```xml
<MCConfiguration>
  <l_current_max>65</l_current_max>
  <l_in_current_max>45</l_in_current_max>
</MCConfiguration>
```

Preview the exact wire diff first, then commit with byte-verified readback:

```sh
focrun config write /dev/ttyACM0 motor resources/schemas/6.06/parameters_mcconf.xml.qz limits.xml --dry-run | jq '.changes'
focrun config write /dev/ttyACM0 motor resources/schemas/6.06/parameters_mcconf.xml.qz limits.xml | jq '{verified, clamped_fields}'
```

## Stream live bench telemetry to JSONL

Record 60 seconds of motor telemetry at 4 Hz (`250 ms` interval) and inspect peak current afterward:

```sh
focrun telemetry /dev/ttyACM0 --watch 250 --count 240 > bench-run.jsonl
jq -s 'max_by(.battery_current_a) | {input_voltage_v, battery_current_a, mosfet_temp_c}' bench-run.jsonl
```

## Verify firmware builds in CI without physical hardware

```sh
focrun fw match build/VESC_60_mk5_6.06.bin 60_mk5 | jq -e '.confidence == "exact"'
focrun fw pack build/VESC_60_mk5_6.06.bin build/VESC_60_mk5_6.06.staged.bin
focrun fw sim build/VESC_60_mk5_6.06.staged.bin --can 7
```
