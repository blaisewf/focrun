## Summary

- What changed and why?

## Verification

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --locked --workspace --all-targets -- -D warnings`
- [ ] `cargo test --locked --workspace`
- [ ] `cargo check --locked --target wasm32-unknown-unknown -p controller-wasm`
- [ ] `npm --prefix apps/workbench run typecheck`
- [ ] `npm --prefix apps/workbench run build`
- [ ] `npm --prefix apps/workbench run test:static`
- [ ] `npm --prefix apps/workbench run test:mobile-web`

## Hardware / Protocol Notes

- Does this change wire framing, configuration serialization, firmware flashing, or motor drive commands? If so, note the upstream `vesc_tool` / `bldc` reference and simulator/bench verification performed.
