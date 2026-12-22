import type { Finding, Parser, Severity } from '../types';

// `<SEV>: [<Tool> <n>-<m>] <message>[  [<file>:<line>]]`; run.tcl's own `ERROR: [run.tcl] ...` fits too.
const MSG = /^(ERROR|CRITICAL WARNING|WARNING): (?:\[([^\]]+)\] )?(.*?)(?:\s*\[([^[\]]+):(\d+)\])?\s*$/;
const MSG_SEV: Record<string, Severity> = { ERROR: 'error', 'CRITICAL WARNING': 'error', WARNING: 'warning' };

// Report severities: Error / Critical Warning / Warning / Advisory.
const rptSev = (s: string): Severity => (/error|critical/i.test(s) ? 'error' : /warning/i.test(s) ? 'warning' : 'info');

function parseMessages(lines: string[]): Finding[] {
  const out: Finding[] = [];
  for (const line of lines) {
    const m = MSG.exec(line);
    if (!m) continue; // INFO is skipped by design
    out.push(m[4]
      ? { file: m[4], line: +m[5], col: 1, severity: MSG_SEV[m[1]], code: m[2], message: m[3] }
      : { line: 1, col: 1, severity: MSG_SEV[m[1]], code: m[2], message: m[3] });
  }
  return out;
}

// report_drc / report_methodology: one finding per `RULE#n Severity` detail block; summary-table rows only for rules
// that have no detail block (e.g. the report hit its max-checks limit).
function parseViolations(lines: string[]): Finding[] {
  const out: Finding[] = [];
  const detailed = new Set<string>();
  const summary: Finding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const row = /^\|\s*([A-Z][A-Z0-9_]*-\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(\d+)\s*\|\s*$/.exec(lines[i]);
    if (row) {
      summary.push({ line: 1, col: 1, severity: rptSev(row[2]), code: row[1], message: `${row[3]} (${row[4]} checks)` });
      continue;
    }
    const d = /^([A-Z][A-Z0-9_]*-\d+)#\d+ (.+?)\s*$/.exec(lines[i]);
    if (!d) continue;
    const desc = (lines[i + 1] ?? '').trim();
    const body: string[] = [];
    for (let j = i + 2; j < lines.length && lines[j].trim() && !lines[j].startsWith('Related violations'); j++) body.push(lines[j].trim());
    detailed.add(d[1]);
    out.push({ line: 1, col: 1, severity: rptSev(d[2]), code: d[1], message: body.join(' ') || desc });
  }
  return [...out, ...summary.filter((f) => !detailed.has(f.code!))];
}

// report_timing_summary: failing WNS/WHS/WPWS from "Design Timing Summary", plus each check_timing count > 0.
function parseTimingSummary(lines: string[]): Finding[] {
  const out: Finding[] = [];
  const h = lines.findIndex((l) => /^\s*WNS\(ns\)\s+TNS\(ns\)/.test(l));
  if (h >= 0 && lines[h + 2]) {
    const names = lines[h].trim().split(/\s{2,}/).map((n) => n.replace('(ns)', ''));
    const vals = lines[h + 2].trim().split(/\s+/);
    const v = (k: string) => Number(vals[names.indexOf(k)]);
    for (const [w, t, n, what] of [
      ['WNS', 'TNS', 'TNS Failing Endpoints', 'Setup'], ['WHS', 'THS', 'THS Failing Endpoints', 'Hold'],
      ['WPWS', 'TPWS', 'TPWS Failing Endpoints', 'Pulse width'],
    ]) {
      if (v(w) < 0) out.push({ line: 1, col: 1, severity: 'error', code: w, message: `${what} timing not met: ${w} ${v(w)} ns, ${t} ${v(t)} ns, ${v(n)} failing endpoints` });
    }
  }
  // Each check appears in the table of contents and again as a section header followed by its "There are N ..." text.
  const checks = new Map<string, Finding>();
  lines.forEach((l, i) => {
    const c = /^\d+\. checking (\w+) \((\d+)\)\s*$/.exec(l);
    if (!c || +c[2] === 0) return;
    const end = lines.findIndex((x, j) => j > i && /^\d+\. checking /.test(x));
    const said = lines.slice(i + 1, end < 0 ? undefined : end).map((x) => x.trim()).filter((x) => /^There (are|is) [1-9]/.test(x));
    const text = said.length ? said.join(' ') : undefined; // only the non-zero sentences of the section
    const prev = checks.get(c[1]);
    if (!prev || text) checks.set(c[1], { line: 1, col: 1, severity: 'warning', code: c[1], message: `check_timing: ${text ?? `${c[2]} ${c[1]}`}` });
  });
  return [...out, ...checks.values()];
}

export const parseVivado: Parser = (text) => {
  const lines = text.split(/\r?\n/);
  const cmd = /^\| Command\s*: (\w+)/m.exec(text)?.[1];
  if (!cmd) return parseMessages(lines);
  if (cmd === 'report_drc' || cmd === 'report_methodology') return parseViolations(lines);
  if (cmd === 'report_timing_summary') return parseTimingSummary(lines);
  return []; // utilization, power, IO, clock, control-set, QoR, report_timing: nothing to flag
};
