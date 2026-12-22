import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hdlDeclLookup, parseVivadoTiming } from '../src/vivadoTiming';
import { lineRows } from '../src/timing';
import { fixture } from './helpers';

const CLOCK_BLOCK = `Clock  Waveform(ns)         Period(ns)      Frequency(MHz)
-----  ------------         ----------      --------------
clk    {0.000 2.000}        4.000           250.000

Intra Clock Table
Clock             WNS(ns)      TNS(ns)
-----             -------      -------
clk                 2.795        0.000
`;

test('Clock Summary + Intra Clock Table -> clock with achieved MHz = 1000/(period - WNS)', () => {
  const [c] = parseVivadoTiming(CLOCK_BLOCK).clocks;
  assert.equal(c.clock, 'clk');
  assert.equal(c.constraintMHz, 250);
  assert.equal(c.slackNs, 2.795);
  assert.ok(Math.abs(c.achievedMHz - 1000 / 1.205) < 1e-9);
});

test('negative WNS gives achieved below target', () => {
  const [c] = parseVivadoTiming(fixture('vivado/timing_summary_routed_fail.rpt')).clocks;
  assert.equal(c.slackNs, -0.205);
  assert.ok(c.achievedMHz < 250 && Math.abs(c.achievedMHz - 1000 / 4.205) < 1e-9);
});

test('Max Delay Paths only: setup paths with slack, data-path hops and destination endpoint; hold paths ignored', () => {
  const r = parseVivadoTiming(fixture('vivado/timing_summary_synth.rpt'));
  assert.equal(r.paths.length, 2); // one clk->clk setup path, one unconstrained (inf) path; the Min Delay path is skipped
  const [p, u] = r.paths;
  assert.deepEqual([p.from, p.to, p.totalNs, p.slackNs], ['u_regs/axil_resp_rptr_reg[0]/C', 'u_regs/axil_n_in_flight_reg[0]/CE', 1.116, 2.795]);
  assert.equal(p.hops.length, 8);
  assert.deepEqual(p.hops[0], { kind: 'logic', delayNs: 0.093, from: 'u_regs/axil_resp_rptr_reg[0]/Q', to: '', net: undefined, src: undefined });
  assert.deepEqual([p.hops[1].kind, p.hops[1].net], ['routing', 'u_regs/axil_resp_rptr_reg_n_0_[0]']);
  assert.equal(u.slackNs, undefined);
  assert.equal(u.to, 's_axil\\\\.awready');
  const [e] = r.endpoints;
  assert.deepEqual([e.cell, e.port, e.arrivalNs, e.slackNs, e.event], ['u_regs/axil_n_in_flight_reg[0]', 'CE', 1.153, 2.795, 'clk']);
});

const HDL = [
  { path: '/w/out/regs/sv/regs.sv', text: 'module aes_register_file_axi_lite (\n  input logic clk\n);\n    logic [1:0] axil_n_in_flight;\n    logic [1:0] axil_resp_rptr;\n    decoded_reg_strb_t decoded_reg_strb_c, decoded_reg_strb;\n    always_ff @(posedge clk) axil_resp_rptr <= axil_resp_rptr + 1;\nendmodule\n' },
  { path: '/w/src/aes_key_schedule.sv', text: 'module aes_key_schedule;\n    state_e       state_q;\nendmodule\n' },
  { path: '/w/src/aes_cipher.sv', text: 'module aes_cipher;\n    state_e state_q;\n    aes_key_schedule u_key_schedule ();\nendmodule\n' },
  { path: '/w/src/aes_top.sv', text: 'module aes_top;\n  aes_register_file_axi_lite #(.W(2)) u_regs (.clk(clk));\nendmodule\n' },
];

test('register cell -> declaration line: bit index, struct field, FSM prefix; LUTs and nets unmapped', () => {
  const look = hdlDeclLookup(HDL);
  assert.deepEqual(look('u_regs/axil_resp_rptr_reg[0]'), { file: '/w/out/regs/sv/regs.sv', line: 5, col: 17 });
  assert.deepEqual(look('u_regs/decoded_reg_strb_reg[irq_mask]'), { file: '/w/out/regs/sv/regs.sv', line: 6, col: 44 });
  assert.equal(look('u_regs/axil_resp_rptr[1]_i_3'), undefined);
  assert.equal(look('u_regs/axil_resp_rptr_reg_n_0_[0]'), undefined);
  assert.equal(look('u_regs/nonexistent_reg'), undefined);
});

test('a name declared in two files is narrowed by its instance, else left unmapped', () => {
  const look = hdlDeclLookup(HDL);
  assert.deepEqual(look('u_core/u_aes_cipher/u_key_schedule/FSM_sequential_state_q_reg[1]'), { file: '/w/src/aes_key_schedule.sv', line: 2, col: 19 });
  assert.equal(look('state_q_reg'), undefined); // no hierarchy to narrow by
  assert.equal(look('u_unknown/state_q_reg'), undefined);
});

test('report + lookup -> timing rows on declaration lines', () => {
  const r = parseVivadoTiming(fixture('vivado/timing_summary_synth.rpt'), hdlDeclLookup(HDL));
  const rows = lineRows([{ name: 'timing_summary_synth', report: r }]);
  assert.deepEqual(rows.map((x) => [x.src.line, x.slackNs]).slice(0, 2), [[4, 2.795], [5, 2.795]]);
});

test('empty and unrelated text', () => {
  assert.deepEqual(parseVivadoTiming(''), { clocks: [], paths: [], endpoints: [] });
  assert.deepEqual(parseVivadoTiming('Slack (MET) : 1.0ns\n  Source: a'), { clocks: [], paths: [], endpoints: [] });
});
