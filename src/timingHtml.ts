import * as path from 'node:path';
import type { ClockReport, LineRow } from './timing';
import { esc, renderTable, type Column } from './tableHtml';

const n2 = (n: number) => n.toFixed(2);
const NONE = '1e9'; // sort key for "no value": sorts last when ascending

const COLUMNS: Column[] = [
  { label: 'Source' }, { label: 'Slack (ns)', num: true }, { label: 'Arrival (ns)', num: true },
  { label: 'Endpoints', num: true }, { label: 'Worst endpoint / path' }, { label: 'Report' },
];

export interface ReportClock { report: string; clock: ClockReport }

// One line per clock above the table: target, achieved and slack (worst setup slack for Vivado).
const clockLine = ({ report, clock: c }: ReportClock) =>
  `<div class="head">${esc(c.clock)}: ${c.constraintMHz.toFixed(2)} MHz target · ${c.achievedMHz.toFixed(2)} MHz achieved · `
  + `<span${c.slackNs < 0 ? ' class="neg"' : ''}>slack ${c.slackNs >= 0 ? '+' : ''}${c.slackNs.toFixed(3)} ns</span> · ${esc(report)}</div>`;

export function renderTimingHtml(rows: LineRow[], nonce: string, cspSource: string, clocks: ReportClock[] = []): string {
  return renderTable({
    columns: COLUMNS,
    header: clocks.map(clockLine).join(''),
    empty: 'No timing rows with source locations. Needs a nextpnr <code>*_timing.json</code> with its sibling <code>*_routed.json</code>, '
      + 'or a Vivado <code>timing_*_routed.rpt</code> whose register names match declarations in the workspace.',
    rows: rows.map((r) => {
      const label = `${path.basename(r.src.file)}:${r.src.line}`;
      const neg = r.slackNs !== undefined && r.slackNs < 0;
      return {
        cells: [
          { text: label, cls: 'src', title: `${r.src.file}:${r.src.line}` },
          { text: r.slackNs === undefined ? '' : n2(r.slackNs), v: r.slackNs ?? NONE, cls: `num${neg ? ' neg' : ''}` },
          { text: n2(r.arrivalNs), v: r.arrivalNs, cls: 'num' },
          { text: r.endpoints ? String(r.endpoints) : '', v: r.endpoints, cls: 'num' },
          { text: r.worst, title: r.worst }, { text: r.report },
        ],
      };
    }),
  }, nonce, cspSource);
}
