# Changelog

## 0.0.4

- **Vivado support.** Problems from `vivado.log` and run logs (`ERROR`, `CRITICAL WARNING` as error, `WARNING`; the message ID such as `Synth 8-6014` is the code, and a trailing `[file:line]` links to the source). Problems from `report_drc`, `report_methodology` (one per violation) and `report_timing_summary` (failing WNS/WHS/WPWS, non-zero `check_timing` checks). Other reports are ignored. `hdlLogLens.tool` accepts `vivado`.
- **Vivado timing.** The Timing view reads `report_timing_summary` / `report_timing` text (`timingGlobs` now also has `**/out/reports/vivado/timing_*_routed.rpt`). Register cells are matched to HDL declarations by name; unmatched cells get no source line.
- The Timing view lists each clock above the table (target, achieved, slack), for nextpnr too.
- Identical problems from logs of the same tool in the same folder are shown once (Vivado's `vivado.log` repeats `synth.log` / `impl.log`).

