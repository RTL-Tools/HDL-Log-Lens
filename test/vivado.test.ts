import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVivado } from '../src/parsers/vivado';
import { detectTool, parseLog } from '../src/parse';
import { dedupe } from '../src/dedupe';
import { fixture } from './helpers';

// Fixtures: trimmed from AES out/reports/vivado (synthesis run). drc_routed.rpt is hand-written in report_drc's
// layout (AES had no routed run yet); timing_summary_routed_fail.rpt is the synth report with its slacks made negative.

test('message with [file:line] (two spaces before it)', () => {
  const [f] = parseVivado('WARNING: [Synth 8-6014] Unused sequential element decoded_reg_strb_reg[module_id] was removed.  [/home/james/Workspace/fpga/AES/out/regs/sv/aes_register_file_axi_lite.sv:290]');
  assert.deepEqual(f, {
    file: '/home/james/Workspace/fpga/AES/out/regs/sv/aes_register_file_axi_lite.sv', line: 290, col: 1,
    severity: 'warning', code: 'Synth 8-6014', message: 'Unused sequential element decoded_reg_strb_reg[module_id] was removed.',
  });
});

test('message with [file:line] after one space', () => {
  const [f] = parseVivado("WARNING: [Synth 8-11067] parameter 'C_COUNT_W' declared inside package 'aes_pkg' shall be treated as localparam [/home/james/Workspace/fpga/AES/src/aes_pkg.sv:110]");
  assert.deepEqual([f.file, f.line, f.code, f.message], ['/home/james/Workspace/fpga/AES/src/aes_pkg.sv', 110, 'Synth 8-11067', "parameter 'C_COUNT_W' declared inside package 'aes_pkg' shall be treated as localparam"]);
});

test('message without location attaches to the log; brackets inside the message are kept', () => {
  const [a, b] = parseVivado('WARNING: [Synth 8-7129] Port s_axil_awprot[2] in module aes_register_file_axi_lite is either unconnected or has no load\nWARNING: [Synth 8-7080] Parallel synthesis criteria is not met\n');
  assert.deepEqual([a.file, a.line, a.code, a.message], [undefined, 1, 'Synth 8-7129', 'Port s_axil_awprot[2] in module aes_register_file_axi_lite is either unconnected or has no load']);
  assert.equal(b.message, 'Parallel synthesis criteria is not met');
});

test('CRITICAL WARNING and ERROR are errors; INFO is skipped; run.tcl errors keep their tag as code', () => {
  const out = parseVivado([
    "CRITICAL WARNING: [Constraints 18-619] A clock with name 'clk' already exists, overwriting the previous clock with the same name. [/w/aes.xdc:1]",
    'ERROR: [Common 17-39] \'launch_runs\' failed due to earlier errors.',
    'ERROR: [run.tcl] synth_1 failed: see /w/out/reports/vivado/synth.log',
    'INFO: [Synth 8-7079] Multithreading enabled for synth_design using a maximum of 7 processes.',
  ].join('\r\n'));
  assert.deepEqual(out.map((f) => [f.severity, f.code]), [['error', 'Constraints 18-619'], ['error', 'Common 17-39'], ['error', 'run.tcl']]);
  assert.deepEqual([out[0].file, out[0].line], ['/w/aes.xdc', 1]);
});

test('vivado.log fixture: every WARNING line, no INFO', () => {
  const out = parseVivado(fixture('vivado/vivado.log'));
  assert.equal(out.length, 33);
  assert.ok(out.every((f) => f.severity === 'warning' && /^\w+ \d+-\d+$/.test(f.code!)));
  assert.ok(out.some((f) => f.file === '/home/james/Workspace/fpga/AES/src/aes_cipher.sv' && f.line === 180));
});

test('synth.log repeats vivado.log: each of its findings is already in vivado.log', () => {
  const key = (f: object) => JSON.stringify(f);
  const viv = new Set(dedupe(parseVivado(fixture('vivado/vivado.log'))).map(key));
  const syn = dedupe(parseVivado(fixture('vivado/synth.log')));
  assert.ok(syn.length > 20);
  assert.ok(syn.every((f) => viv.has(key(f))));
  // Within one log the repeated "Port s_axil\.awaddr[7] in module aes_top" warning collapses too.
  assert.ok(parseVivado(fixture('vivado/vivado.log')).length > dedupe(parseVivado(fixture('vivado/vivado.log'))).length);
});

test('detection: vivado folder / file name, and content for runme.log copies and reports', () => {
  assert.equal(detectTool('/w/out/reports/vivado/synth.log', ''), 'vivado');
  assert.equal(detectTool('/w/vivado.log', ''), 'vivado');
  assert.equal(detectTool('/w/x/synth.log', fixture('vivado/synth.log')), 'vivado');
  assert.equal(detectTool('/w/x/session.log', fixture('vivado/vivado.log')), 'vivado');
  assert.equal(detectTool('/w/x/drc.rpt', fixture('vivado/drc_routed.rpt')), 'vivado');
  assert.equal(detectTool('/w/x/a.log', 'WARNING: [Synth 8-7080] Parallel synthesis criteria is not met\n'), 'vivado');
  // Other tools still win on their own content.
  assert.equal(detectTool('/w/x/a.log', fixture('yosys/yosys.log')), 'yosys');
});

test('DRC report: one finding per detail block, summary row only for rules without details', () => {
  const out = parseVivado(fixture('vivado/drc_routed.rpt'));
  assert.deepEqual(out.map((f) => [f.code, f.severity]), [['NSTD-1', 'error'], ['UCIO-1', 'warning'], ['PLHOLDVIO-2', 'info']]);
  assert.match(out[1].message, /^3 out of 4 logical ports have no user assigned specific location constraint/);
  assert.equal(out[2].message, 'Non-Optimal Hold Timing (1 checks)');
  assert.deepEqual(parseVivado('| Command : report_drc\n| UCIO-1 | Warning | Unconstrained Logical Port | 1 |\n').map((f) => [f.code, f.severity, f.message]),
    [['UCIO-1', 'warning', 'Unconstrained Logical Port (1 checks)']]);
});

test('methodology report: TIMING-18 detail blocks', () => {
  const out = parseVivado(fixture('vivado/methodology_synth.rpt'));
  assert.equal(out.length, 3);
  assert.ok(out.every((f) => f.code === 'TIMING-18' && f.severity === 'warning' && f.file === undefined));
  assert.equal(out[1].message, 'An input delay is missing on rst_n relative to the rising and/or falling clock edge(s) of clk.');
});

test('timing summary, positive WNS: no slack findings, one warning per non-zero check_timing', () => {
  const out = parseVivado(fixture('vivado/timing_summary_synth.rpt'));
  assert.deepEqual(out.map((f) => [f.code, f.severity, f.message]), [
    ['no_input_delay', 'warning', 'check_timing: There are 215 input ports with no input delay specified. (HIGH)'],
    ['no_output_delay', 'warning', 'check_timing: There are 200 ports with no output delay specified. (HIGH)'],
  ]);
});

test('timing summary, negative WNS and WHS: an error for each', () => {
  const out = parseVivado(fixture('vivado/timing_summary_routed_fail.rpt')).filter((f) => f.severity === 'error');
  assert.deepEqual(out.map((f) => [f.code, f.message]), [
    ['WNS', 'Setup timing not met: WNS -0.205 ns, TNS -1.234 ns, 12 failing endpoints'],
    ['WHS', 'Hold timing not met: WHS -0.01 ns, THS -0.02 ns, 2 failing endpoints'],
  ]);
});

test('utilization and other reports give no findings', () => {
  const head = (cmd: string) => `| Tool Version : Vivado v.2024.2 (lin64)\n| Command      : ${cmd} -file x.rpt\n| Site Type | Used | Fixed |\n| CLB LUTs | 930 | 0 |\nWARNING: x\n`;
  for (const cmd of ['report_utilization', 'report_power', 'report_io', 'report_clock_utilization', 'report_control_sets', 'report_timing', 'report_cdc']) {
    assert.deepEqual(parseVivado(head(cmd)), [], cmd);
  }
  assert.deepEqual(parseLog('/w/out/reports/vivado/utilization_synth.rpt', head('report_utilization'))?.findings, []);
});

test('empty input', () => {
  assert.deepEqual(parseVivado(''), []);
});

test('check_timing: only the non-zero sentences of a section (real routed report wording)', () => {
  const text = [
    '| Command : report_timing_summary', 'check_timing report', '5. checking no_input_delay (1)', '6. checking no_output_delay (0)', '',
    '5. checking no_input_delay (1)', '-------------------------------', ' There are 0 input ports with no input delay specified.', '',
    ' There is 1 input port with no input delay but user has a false path constraint. (MEDIUM)', '', '',
    '6. checking no_output_delay (0)', '--------------------------------', ' There are 0 ports with no output delay specified.',
  ].join('\n');
  assert.deepEqual(parseVivado(text).map((f) => [f.code, f.message]), [
    ['no_input_delay', 'check_timing: There is 1 input port with no input delay but user has a false path constraint. (MEDIUM)'],
  ]);
});
