import type { ClockReport, Endpoint, Hop, PathReport, SrcLoc, TimingReport } from './timing';

export type CellSrc = (cell: string) => SrcLoc | undefined; // hierarchical cell name (no pin) -> HDL line

const num = (s: string | undefined) => (s === undefined || s === 'inf' ? undefined : Number(s));
const cellOf = (pin: string) => pin.replace(/\/[^/]+$/, ''); // `u_regs/x_reg[0]/Q` -> `u_regs/x_reg[0]`

// report_timing_summary / report_timing text. Clocks need the summary's "Clock Summary" and "Intra Clock Table";
// paths come from every "Max Delay Paths" block (setup), worst first as Vivado prints them.
export function parseVivadoTiming(text: string, srcOf?: CellSrc): TimingReport {
  const lines = text.split(/\r?\n/);

  const period = new Map<string, { periodNs: number; mhz: number }>();
  const wns = new Map<string, number>();
  let table: 'clocks' | 'intra' | undefined;
  for (const l of lines) {
    if (/^Clock\s+Waveform\(ns\)\s+Period\(ns\)\s+Frequency\(MHz\)/.test(l)) { table = 'clocks'; continue; }
    if (/^Clock\s+WNS\(ns\)/.test(l)) { table = 'intra'; continue; }
    if (!table || /^-+[\s-]*$/.test(l)) continue;
    if (!l.trim()) { table = undefined; continue; }
    const c = table === 'clocks' && /^\s*(\S+)\s+\{[^}]*\}\s+([\d.]+)\s+([\d.]+)/.exec(l);
    if (c) period.set(c[1], { periodNs: +c[2], mhz: +c[3] });
    const w = table === 'intra' && /^\s*(\S+)\s+(-?[\d.]+)\s/.exec(l);
    if (w) wns.set(w[1], +w[2]);
  }
  const clocks: ClockReport[] = [...period].flatMap(([clock, p]) => {
    const s = wns.get(clock);
    return s === undefined ? [] : [{ clock, constraintMHz: p.mhz, achievedMHz: 1000 / (p.periodNs - s), slackNs: s }];
  });

  const paths: PathReport[] = [];
  const endpoints: Endpoint[] = [];
  let max = false;
  interface Section { clock: boolean; hops: Hop[]; arrival?: number }
  let cur: { slack?: number; from: string; to: string; group: string; delay: number; sections: Section[] } | undefined;
  const flush = () => {
    if (!cur?.to) { cur = undefined; return; } // a block cut off before its Destination line
    // The hop table's sections are split by dashes: [source clock path,] data path, destination clock path, ...
    const data = cur.sections.find((x) => !x.clock && x.hops.length);
    paths.push({ from: cur.from, to: cur.to, totalNs: cur.delay, slackNs: cur.slack, hops: data?.hops ?? [] });
    const cell = cellOf(cur.to);
    endpoints.push({
      net: cur.from, driver: cellOf(cur.from), cell, port: cur.to.slice(cell.length + 1), event: cur.group,
      arrivalNs: data?.arrival ?? cur.delay, slackNs: cur.slack, src: srcOf?.(cell),
    });
    cur = undefined;
  };
  for (const l of lines) {
    if (/^(Max Delay Paths|Min Delay Paths|Pulse Width Checks)\s*$/.test(l)) { flush(); max = l.startsWith('Max'); continue; }
    if (!max) continue;
    const s = /^Slack(?: \((?:MET|VIOLATED)\))?\s*:\s*(-?[\d.]+|inf)/.exec(l);
    if (s) { flush(); cur = { slack: num(s[1]), from: '', to: '', group: '', delay: 0, sections: [] }; continue; }
    if (!cur) continue;
    let m: RegExpExecArray | null;
    if ((m = /^\s+Source:\s+(\S+)/.exec(l))) cur.from = m[1];
    else if ((m = /^\s+Destination:\s+(\S+)/.exec(l))) cur.to = m[1];
    else if ((m = /^\s+Path Group:\s+(\S+)/.exec(l))) cur.group = m[1];
    else if ((m = /^\s+Data Path Delay:\s+(-?[\d.]+)ns/.exec(l))) cur.delay = +m[1];
    else if (/^\s+-{20,}/.test(l)) cur.sections.push({ clock: false, hops: [] });
    else if (cur.sections.length && (m = /^(.*?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(?:[rf]\s+)?(\S.*?)?\s*$/.exec(l))) {
      const sec = cur.sections[cur.sections.length - 1];
      if (/\(clock /.test(m[1])) sec.clock = true;
      const routing = /\bnet \(/.test(m[1]);
      const res = m[4] ?? '';
      sec.arrival = +m[3];
      sec.hops.push({
        kind: routing ? 'routing' : 'logic', delayNs: +m[2], from: routing ? '' : res, to: '', net: routing ? res : undefined,
        src: routing || !res ? undefined : srcOf?.(cellOf(res)),
      });
    }
  }
  flush();
  return { clocks, paths, endpoints };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const KEYWORD_TYPE = '(?:wire|reg|logic|bit|byte|int|integer|shortint|longint|signed|unsigned|var)';

// Register cell -> its declaration line. Vivado names a register `<signal>_reg`, with bit/field indices
// (`[3]`, `[field]`), FSM prefixes and replication suffixes. Only `_reg` cells are mapped; LUTs and nets are not.
// A name declared in several files is narrowed by the instance above it (`u_regs/...` -> the module instantiated as
// u_regs); if it is still ambiguous it gets no line: a wrong jump is worse than none.
// shortcut: regex declaration search, not an HDL parser; upgrade if Vivado runs can export cell -> file:line (see README).
export function hdlDeclLookup(files: { path: string; text: string }[]): CellSrc {
  const split = files.map((f) => ({ ...f, lines: f.text.split(/\r?\n/) }));
  const cache = new Map<string, SrcLoc | undefined>();
  const moduleOfInst = (inst: string) => {
    const re = new RegExp(`\\b(\\w+)\\s*(?:#\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*)?\\b${esc(inst)}\\s*\\(`);
    const mods = new Set(files.flatMap((f) => { const m = re.exec(f.text); return m ? [m[1]] : []; }));
    return mods.size === 1 ? [...mods][0] : undefined;
  };
  return (cell) => {
    if (cache.has(cell)) return cache.get(cell);
    const parts = cell.split('/');
    const leaf = parts.pop()!.replace(/^FSM_(?:sequential|onehot|gray)_/, '');
    const m = /^(.+?)_reg(?:_rep)?(?:_\d+)?(?:__\d+)?(?:\[|$)/.exec(leaf);
    const name = m?.[1].split('\\')[0]; // `s_axil\.awaddr_reg` -> `s_axil`
    let hit: SrcLoc | undefined;
    if (name && /^\w+$/.test(name)) {
      const decl = new RegExp(
        `^\\s*(?:(?:input|output|inout)\\s+)?(?:${KEYWORD_TYPE}|\\w+_[tes]|\\w+::\\w+)\\b[^;=()]*?\\b(${name})\\b\\s*(?:\\[[^\\]]*\\]\\s*)*(?:[;,=)]|$)`
        + `|^\\s*signal\\s+(?:\\w+\\s*,\\s*)*(${name})\\b[^:]*:`, 'i');
      let cands = split.flatMap((f) => f.lines.flatMap((l, i) => {
        const d = decl.exec(l);
        return d ? [{ file: f.path, text: f.text, line: i + 1, col: d.index + d[0].lastIndexOf(d[1] ?? d[2]) + 1 }] : [];
      }));
      if (new Set(cands.map((c) => c.file)).size > 1 && parts.length) {
        const mod = moduleOfInst(parts[parts.length - 1].replace(/\[[^\]]*\]/g, '').split('.').pop()!);
        if (mod) cands = cands.filter((c) => new RegExp(`\\b(?:module|entity)\\s+${mod}\\b`).test(c.text));
      }
      if (cands.length === 1) hit = { file: cands[0].file, line: cands[0].line, col: cands[0].col };
    }
    cache.set(cell, hit);
    return hit;
  };
}
