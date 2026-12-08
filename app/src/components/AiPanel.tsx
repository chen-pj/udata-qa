import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, KeyRound, Plus, Send } from 'lucide-react';
import type { CatalogTable, SchoolInfo } from '../types';
import { duckdbEngine } from '../services/duckdbService';
import { runCode } from '../services/pyService';
import {
  decryptKey,
  encryptKey,
  explain,
  isStatQuestion,
  MAX_ROWS_STAT,
  writePython,
  keyStore,
  listModels,
  MAX_ROWS,
  pickTables,
  writeSQL,
  type AskEnv,
  type ChartSpec,
  type EncryptedKey,
  type Plan,
  type ViewContext,
} from '../services/aiService';
import { DATA_BASE_URL } from '../utils/catalogUtils';
import { EChart } from './EChart';

interface Result {
  cols: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
}
interface Turn {
  q: string;
  text: string;
  err?: boolean;
  plan?: Plan;
  res?: Result;
  at: string;
}
interface Convo {
  id: string;
  title: string;
  at: string;
  turns: Turn[];
}

const CONV_KEY = 'udataConvos';
const MODEL_KEY = 'udataModel';
const THU_NAME = '東海大學';
const fmt = (v: unknown) =>
  v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))
    ? '—'
    : typeof v === 'number'
      ? v.toLocaleString('zh-TW', { maximumFractionDigits: 2 })
      : String(v);
const now = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function loadConvos(): Convo[] {
  try {
    return JSON.parse(localStorage.getItem(CONV_KEY) || '[]');
  } catch {
    return [];
  }
}
function saveConvos(list: Convo[]) {
  for (let keep = list.length; keep > 0; keep--) {
    try {
      localStorage.setItem(CONV_KEY, JSON.stringify(list.slice(0, keep)));
      return;
    } catch {
      /* 空間不足就少存幾段舊對話 */
    }
  }
}

/** 簡單的文字排版：**粗體**、以「- 」開頭的條列 */
function Md({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const bold = (s: string) =>
    s.split(/(\*\*.+?\*\*)/g).map((x, i) => (x.startsWith('**') ? <b key={i}>{x.slice(2, -2)}</b> : <React.Fragment key={i}>{x}</React.Fragment>));
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length} className="my-1.5 list-disc pl-5 space-y-0.5">{list.map((l, i) => <li key={i}>{bold(l)}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const m = l.match(/^(?:[-•・]|\*(?=\s)|\d+[.、])\s*(.*)$/);
    if (m) {
      list.push(m[1]);
      continue;
    }
    flush();
    if (l) blocks.push(/^\*\*[^*]+\*\*$/.test(l) ? <p key={blocks.length} className="mb-2 font-serif-tc text-[19px] font-bold leading-snug text-[#1f3350]">{l.slice(2, -2)}</p> : <p key={blocks.length} className="mb-1.5">{bold(l)}</p>);
  }
  flush();
  return <div className="text-[16.5px] leading-relaxed text-[#1f2937]">{blocks}</div>;
}

/* ------------------------------------------------------------ 圖表 */
const isYear = (c: string) => /年度$/.test(c);
function autoChart(res: Result): ChartSpec {
  const num = res.cols.filter((c) => res.rows.some((r) => typeof r[c] === 'number') && !isYear(c));
  const txt = res.cols.filter((c) => res.rows.some((r) => typeof r[c] === 'string'));
  const yr = res.cols.find(isYear);
  if (!num.length || res.rows.length < 2) return { type: 'none' };
  if (yr && new Set(res.rows.map((r) => r[yr])).size > 1) return { type: 'line', x: yr, y: [num[0]], series: txt[0] || '' };
  if (txt.length) return { type: res.rows.length > 8 ? 'hbar' : 'bar', x: txt[0], y: [num[0]] };
  return { type: 'none' };
}
const SERIES = ['#2f80ed', '#1f3350', '#7f9c8c', '#c9a54c', '#5a7da8', '#9db5a7', '#8c96a8'];
/** 統計題的圖：不依 AI 指定的圖型，直接依資料形狀畫（分組點圖／年度折線／兩數值散佈） */
function statChart(res: Result): { option: Record<string, unknown>; height: number } | null {
  const rows = res.rows;
  if (rows.length < 3) return null;
  const isNum = (c: string) => rows.some((r) => typeof r[c] === 'number') && !isYear(c) && !/代碼/.test(c);
  const nums = res.cols.filter(isNum);
  if (!nums.length) return null;
  const distinct = (c: string) => new Set(rows.map((r) => r[c])).size;
  const groupCol = res.cols.find((c) => rows.some((r) => typeof r[c] === 'string') && !/名稱|代碼/.test(c) && distinct(c) >= 2 && distinct(c) <= 8);
  const yearCol = res.cols.find((c) => isYear(c) && distinct(c) > 2);
  const nameCol = res.cols.find((c) => /學校名稱/.test(c)) || res.cols.find((c) => rows.some((r) => typeof r[c] === 'string'));
  const yc = nums[nums.length - 1];
  const isThu = (r: Record<string, unknown>) => res.cols.some((c) => String(r[c] ?? '').includes(THU_NAME));
  const axis = { splitLine: { lineStyle: { color: '#eeece6' } }, axisLabel: { color: '#64748b' } };
  const base = { animation: false, textStyle: { fontFamily: 'Noto Sans TC, sans-serif' }, grid: { left: 8, right: 24, top: 36, bottom: 8, containLabel: true } };
  const nm = (r: Record<string, unknown>) => String(r[nameCol || ''] ?? '').replace(/^.*學校財團法人/, '');
  if (yearCol && !groupCol) {
    const years = [...new Set(rows.map((r) => Number(r[yearCol])))].sort((a, b) => a - b);
    const avg = years.map((y) => { const v = rows.filter((r) => Number(r[yearCol]) === y && typeof r[yc] === 'number').map((r) => r[yc] as number); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
    const thu = years.map((y) => (rows.find((r) => Number(r[yearCol]) === y && isThu(r))?.[yc] as number | undefined) ?? null);
    const fitOf = (vals: (number | null)[]) => {
      const pts = years.map((y, i) => [y, vals[i]] as [number, number | null]).filter((p): p is [number, number] => p[1] != null);
      if (pts.length < 3) return null;
      const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
      const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0), sxy = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
      const b = sxx ? sxy / sxx : 0;
      return { b, line: years.map((y) => my + b * (y - mx)) };
    };
    const fa = fitOf(avg), ft = fitOf(thu);
    return { height: 300, option: { ...base, tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => fmt(v) }, legend: { top: 0 },
      xAxis: { type: 'category', data: years.map(String) }, yAxis: { type: 'value', scale: true, ...axis },
      series: [{ name: '全部平均', type: 'line', data: avg, itemStyle: { color: '#2f80ed' } },
        ...(fa ? [{ name: `平均趨勢線（每年 ${fa.b >= 0 ? '+' : ''}${fa.b.toFixed(2)}）`, type: 'line', symbol: 'none', data: fa.line, lineStyle: { type: 'dashed', width: 2, color: '#2f80ed' }, itemStyle: { color: '#2f80ed' } }] : []),
        ...(ft ? [{ name: `東海趨勢線（每年 ${ft.b >= 0 ? '+' : ''}${ft.b.toFixed(2)}）`, type: 'line', symbol: 'none', data: ft.line, lineStyle: { type: 'dashed', width: 2, color: '#e07a2e' }, itemStyle: { color: '#e07a2e' } }] : []), ...(thu.some((v) => v != null) ? [{ name: '東海', type: 'line', data: thu, lineStyle: { width: 3 }, itemStyle: { color: '#e07a2e' } }] : [])] } };
  }
  if (groupCol) {
    const groups = [...new Set(rows.map((r) => String(r[groupCol])))];
    const jit = (i: number) => { const x = Math.sin((i + 1) * 12.9898) * 43758.5453; return (x - Math.floor(x) - 0.5) * 0.6; };
    const pts = (thu: boolean) => rows.map((r, i) => ({ r, i })).filter((x) => typeof x.r[yc] === 'number' && isThu(x.r) === thu)
      .map((x) => ({ name: nm(x.r), value: [groups.indexOf(String(x.r[groupCol])) + jit(x.i), x.r[yc]] }));
    const q = (a: number[], p: number) => { const i = (a.length - 1) * p, lo = Math.floor(i); return a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (i - lo); };
    const stats = groups.map((g, i) => {
      const v = rows.filter((r) => String(r[groupCol]) === g && typeof r[yc] === 'number').map((r) => r[yc] as number).sort((a, b) => a - b);
      if (!v.length) return null;
      const iqr = q(v, 0.75) - q(v, 0.25);
      const inFence = v.filter((x) => x >= q(v, 0.25) - 1.5 * iqr && x <= q(v, 0.75) + 1.5 * iqr);
      return { i, n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length, q1: q(v, 0.25), med: q(v, 0.5), q3: q(v, 0.75), lo: inFence[0], hi: inFence[inFence.length - 1] };
    }).filter((x): x is NonNullable<typeof x> => !!x);
    const box = {
      type: 'custom', z: 1, silent: true,
      data: stats.map((t) => [t.i, t.q1, t.med, t.q3, t.lo, t.hi]),
      renderItem: (_p: unknown, api: { value: (i: number) => number; coord: (v: number[]) => number[] }) => {
        const x = api.value(0), w = 0.26;
        const A = api.coord([x - w, api.value(3)]), B = api.coord([x + w, api.value(1)]);
        const med = api.coord([x, api.value(2)]), lo = api.coord([x, api.value(4)]), hi = api.coord([x, api.value(5)]), top = api.coord([x, api.value(3)]), bot = api.coord([x, api.value(1)]);
        const st = { stroke: '#1f3350', lineWidth: 2 };
        return { type: 'group', children: [
          { type: 'rect', shape: { x: A[0], y: A[1], width: B[0] - A[0], height: B[1] - A[1] }, style: { fill: 'rgba(31,51,80,.07)', ...st } },
          { type: 'line', shape: { x1: A[0], y1: med[1], x2: B[0], y2: med[1] }, style: { ...st, lineWidth: 3 } },
          { type: 'line', shape: { x1: top[0], y1: top[1], x2: hi[0], y2: hi[1] }, style: st },
          { type: 'line', shape: { x1: bot[0], y1: bot[1], x2: lo[0], y2: lo[1] }, style: st },
          { type: 'line', shape: { x1: hi[0] - 10, y1: hi[1], x2: hi[0] + 10, y2: hi[1] }, style: st },
          { type: 'line', shape: { x1: lo[0] - 10, y1: lo[1], x2: lo[0] + 10, y2: lo[1] }, style: st },
        ] };
      },
    };
    const sub = stats.map((t) => `${groups[t.i]} n=${t.n} 平均 ${fmt(t.mean)} 中位數 ${fmt(t.med)}`).join('　｜　');
    return { height: 360, option: { ...base, grid: { ...base.grid, top: 54 },
      title: { text: sub, left: 'center', top: 0, textStyle: { fontSize: 13, fontWeight: 'normal', color: '#475569' } },
      tooltip: { trigger: 'item', confine: true, formatter: (p: { data: { name?: string; value: number[] } }) => (p.data?.name ? `${p.data.name}<br>${yc}：${fmt(p.data.value[1])}` : '') },
      xAxis: { type: 'value', min: -1, max: groups.length, interval: 1, axisLabel: { color: '#334155', fontSize: 15, formatter: (v: number) => (Number.isInteger(v) ? groups[v] ?? '' : '') }, splitLine: { show: false } },
      yAxis: { type: 'value', scale: true, name: yc, ...axis },
      series: [
        box,
        { type: 'scatter', symbolSize: 8, itemStyle: { color: 'rgba(47,128,237,.55)' }, data: pts(false) },
        { type: 'scatter', symbolSize: 16, z: 5, itemStyle: { color: '#e07a2e' }, data: pts(true).map((d) => ({ ...d, name: '★ ' + d.name })) },
        { type: 'scatter', symbol: 'diamond', symbolSize: 14, z: 6, itemStyle: { color: '#fff', borderColor: '#1f3350', borderWidth: 2 }, data: stats.map((t) => ({ name: `${groups[t.i]} 平均`, value: [t.i, t.mean] })) },
      ] } };
  }
  const xc = nums.length > 1 ? nums[nums.length - 2] : null;
  if (xc) {
    const pts = (thu: boolean) => rows.filter((r) => typeof r[xc] === 'number' && typeof r[yc] === 'number' && isThu(r) === thu).map((r) => ({ name: (thu ? '★ ' : '') + nm(r), value: [r[xc], r[yc]] }));
    const all = rows.filter((r) => typeof r[xc] === 'number' && typeof r[yc] === 'number');
    const n = all.length, mx = all.reduce((a, r) => a + (r[xc] as number), 0) / n, my = all.reduce((a, r) => a + (r[yc] as number), 0) / n;
    const sxx = all.reduce((a, r) => a + ((r[xc] as number) - mx) ** 2, 0), syy = all.reduce((a, r) => a + ((r[yc] as number) - my) ** 2, 0), sxy = all.reduce((a, r) => a + ((r[xc] as number) - mx) * ((r[yc] as number) - my), 0);
    const b = sxx ? sxy / sxx : 0, rr = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
    const xs = all.map((r) => r[xc] as number), x0 = Math.min(...xs), x1 = Math.max(...xs);
    return { height: 380, option: { ...base, grid: { ...base.grid, top: 40, bottom: 34 },
      title: { text: `n=${n}　r = ${rr.toFixed(2)}　R² = ${(rr * rr).toFixed(2)}　斜率 ${b.toFixed(4)}`, left: 'center', top: 0, textStyle: { fontSize: 14, fontWeight: 'normal', color: '#475569' } },
      tooltip: { trigger: 'item', confine: true, formatter: (p: { data: { name?: string; value: number[] } }) => `${p.data.name ?? ''}<br>${xc}：${fmt(p.data.value[0])}<br>${yc}：${fmt(p.data.value[1])}` },
      xAxis: { type: 'value', scale: true, name: xc, nameLocation: 'middle', nameGap: 28, ...axis }, yAxis: { type: 'value', scale: true, name: yc, ...axis },
      series: [{ type: 'scatter', symbolSize: 9, itemStyle: { color: 'rgba(47,128,237,.6)' }, data: pts(false) }, { type: 'scatter', symbolSize: 16, z: 5, itemStyle: { color: '#e07a2e' }, data: pts(true) },
        { type: 'line', symbol: 'none', silent: true, lineStyle: { color: '#1f3350', type: 'dashed', width: 2 }, data: [[x0, my + b * (x0 - mx)], [x1, my + b * (x1 - mx)]] }] } };
  }
  return null;
}
function chartOption(plan: Plan, res: Result): { option: Record<string, unknown>; height: number } | null {
  if (plan.py) return statChart(res);
  let spec = plan.chart || {};
  if (!(spec.type && (spec.type === 'none' || (spec.x && res.cols.includes(spec.x))))) spec = autoChart(res);
  let ys = (Array.isArray(spec.y) ? spec.y : [spec.y]).filter((c): c is string => !!c && res.cols.includes(c));
  if (!ys.length && spec.type !== 'none') {
    spec = autoChart(res);
    ys = (spec.y as string[]) || [];
  }
  if (!spec.type || spec.type === 'none' || !spec.x || !ys.length || !res.rows.length) return null;
  if (spec.type !== 'scatter' && res.rows.every((r) => typeof r[spec.x!] === 'number') && !isYear(spec.x)) return null;
  const rows = res.rows.slice(0, 200);
  const label = (r: Record<string, unknown>) => res.cols.filter((c) => typeof r[c] === 'string').map((c) => r[c]).join(' ');
  const isThu = (s: unknown) => String(s ?? '').includes(THU_NAME);
  const base = {
    animation: false,
    textStyle: { fontFamily: 'Noto Sans TC, sans-serif' },
    tooltip: { trigger: spec.type === 'scatter' ? 'item' : 'axis', confine: true, valueFormatter: (v: unknown) => fmt(v) },
    grid: { left: 8, right: spec.type === 'hbar' ? 56 : 20, top: 30, bottom: 8, containLabel: true },
  };
  const valAxis = { type: 'value', scale: spec.type === 'line', splitLine: { lineStyle: { color: '#eeece6' } }, axisLabel: { color: '#64748b' } };
  if (spec.type === 'scatter') {
    const yc = ys.find((c) => c !== spec.x) || ys[0];
    return {
      height: 320,
      option: {
        ...base,
        tooltip: { trigger: 'item', confine: true, formatter: (p: { data: unknown[] }) => `${p.data[2]}<br>${spec.x}：${fmt(p.data[0])}<br>${yc}：${fmt(p.data[1])}` },
        xAxis: { ...valAxis, scale: true, name: spec.x, nameLocation: 'middle', nameGap: 26 },
        yAxis: { ...valAxis, scale: true, name: yc },
        series: [{ type: 'scatter', data: rows.map((r) => [r[spec.x!], r[yc], label(r)]), symbolSize: (d: unknown[]) => (isThu(d[2]) ? 13 : 8),
          itemStyle: { color: (p: { data: unknown[] }) => (isThu(p.data[2]) ? '#e07a2e' : 'rgba(47,128,237,.7)') } }],
      },
    };
  }
  const kind = spec.type === 'line' ? 'line' : 'bar';
  const horizontal = spec.type === 'hbar';
  let labels: unknown[];
  let series: object[];
  if (spec.series && res.cols.includes(spec.series)) {
    labels = [...new Set(rows.map((r) => r[spec.x!]))];
    const groups = [...new Set(rows.map((r) => r[spec.series!]))].slice(0, 8);
    let k = 0;
    series = groups.map((g) => {
      const color = isThu(g) ? '#e07a2e' : SERIES[k++ % SERIES.length];
      return { type: kind, name: String(g), data: labels.map((l) => rows.find((r) => r[spec.x!] === l && r[spec.series!] === g)?.[ys[0]] ?? null),
        connectNulls: true, lineStyle: { width: isThu(g) ? 3 : 2, color }, itemStyle: { color } };
    });
  } else {
    labels = rows.map((r) => r[spec.x!]);
    const anyThu = rows.some((r) => isThu(label(r)));
    const allThu = rows.every((r) => isThu(label(r)));
    series = ys.map((y, i) => ({
      type: kind, name: y, data: rows.map((r) => r[y]),
      itemStyle: { color: ys.length === 1 && anyThu && !allThu ? (p: { dataIndex: number }) => (isThu(label(rows[p.dataIndex])) ? '#e07a2e' : '#2f80ed') : SERIES[i % SERIES.length] },
      label: { show: ys.length === 1 && rows.length <= 20, position: horizontal ? 'right' : 'top', formatter: (p: { value: unknown }) => fmt(p.value), fontSize: 11 },
    }));
  }
  const catAxis = { type: 'category', data: labels, axisTick: { show: false }, axisLabel: { color: '#334155', interval: 0, hideOverlap: !horizontal } };
  return {
    height: horizontal ? Math.max(240, Math.min(560, labels.length * 24 + 50)) : 280,
    option: {
      ...base,
      grid: { ...base.grid, top: series.length > 4 ? 62 : series.length > 1 ? 36 : 22 },
      legend: series.length > 1 ? { top: 0, textStyle: { color: '#334155' } } : undefined,
      xAxis: horizontal ? valAxis : catAxis,
      yAxis: horizontal ? { ...catAxis, inverse: true } : valAxis,
      series,
    },
  };
}

function ResultCard({ turn, tables, onRerun, part = 'all' }: { turn: Turn; tables: CatalogTable[]; onRerun: (sql: string) => Promise<void>; part?: 'all' | 'text' | 'detail' }) {
  const [sql, setSql] = useState(turn.plan?.sql || '');
  const [err, setErr] = useState('');
  const ch = useMemo(() => (turn.plan && turn.res ? chartOption(turn.plan, turn.res) : null), [turn.plan, turn.res]);
  if (turn.err || !turn.plan || !turn.res) {
    return <div className={`rounded-xl border border-[#e5e1d8] bg-white p-4 ${turn.err ? 'text-[#b42318]' : ''}`}><Md text={turn.text} /></div>;
  }
  const res = turn.res;
  const srcs = turn.plan.tables.map((id) => tables.find((t) => t.id === id)).filter(Boolean) as CatalogTable[];
  const card = 'rounded-xl border border-[#e5e1d8] bg-white p-4 shadow-[0_2px_10px_rgba(31,51,80,0.04)]';
  const textPart = (
    <>
      <div className="mb-2 flex items-center gap-2 text-[13.5px] text-[#7f9c8c]">
        <span className="font-semibold text-[#1f3350]">AI 回答</span>
        <span>{turn.at}</span>
        <button type="button" className="ml-auto rounded-md border border-[#e5e1d8] px-2 py-0.5 text-[#475569] hover:border-[#c9a54c]"
          onClick={() => navigator.clipboard?.writeText(turn.text + (turn.plan?.notes ? `\n口徑：${turn.plan.notes}` : ''))}>複製</button>
      </div>
      <Md text={turn.text} />
      {turn.plan.notes && <div className="mt-2 rounded-r-md border-l-[3px] border-[#c9a54c] bg-[#faf6ec] px-3 py-1.5 text-[14.5px] text-[#64748b]">口徑：{turn.plan.notes}</div>}
    </>
  );
  const detailPart = (
    <>
      {ch && (
        <div className="mt-3 border-t border-[#f0ede6] pt-3">
          {turn.plan.title && <div className="font-serif-tc text-[17.5px] font-bold text-[#1f3350]">{turn.plan.title}</div>}
          <EChart option={ch.option} height={ch.height} />
        </div>
      )}
      {turn.plan.py && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[15px] font-semibold text-[#1f3350]">查看統計計算（Python）</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[#f4f2ee] p-3 text-[13.5px] leading-relaxed text-[#1f2937]">{turn.plan.py.out}</pre>
          <pre className="mt-2 max-h-60 overflow-auto rounded-lg border border-[#e5e1d8] bg-[#faf9f6] p-3 font-mono text-[13px] text-[#475569]">{turn.plan.py.code}</pre>
        </details>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer text-[15px] font-semibold text-[#1f3350]">查看資料表（{res.rows.length}{res.truncated ? '+' : ''} 筆）</summary>
        <div className="table-scroll mt-2 max-h-[300px] overflow-auto rounded-lg border border-[#e5e1d8]">
          <table className="min-w-full text-[14.5px]">
            <thead className="sticky top-0 bg-[#f4f2ee]"><tr>{res.cols.map((c) => <th key={c} className="whitespace-nowrap px-2.5 py-1.5 text-left font-semibold text-[#1f3350]">{c}</th>)}</tr></thead>
            <tbody>
              {res.rows.slice(0, 200).map((r, i) => (
                <tr key={i} className={res.cols.some((c) => String(r[c] ?? '').includes(THU_NAME)) ? 'bg-[#e07a2e]/10' : 'border-t border-[#f0ede6]'}>
                  {res.cols.map((c) => <td key={c} className={`whitespace-nowrap px-2.5 py-1 ${typeof r[c] === 'number' ? 'text-right tabular-nums' : ''}`}>{isYear(c) ? String(r[c] ?? '—') : fmt(r[c])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <div className="mt-2 text-[13.5px] text-[#94a3b8]">
        資料來源：{srcs.map((t, i) => <React.Fragment key={t.id}>{i ? '；' : ''}{t.detail_url ? <a className="underline" href={t.detail_url} target="_blank" rel="noopener">{t.title}</a> : t.title}</React.Fragment>)}
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer text-[14px] text-[#64748b]">查看／修改查詢語法</summary>
        <textarea value={sql} onChange={(e) => setSql(e.target.value)} spellCheck={false}
          className="mt-1 h-28 w-full rounded-lg border border-[#e5e1d8] bg-[#faf9f6] p-2 font-mono text-[13.5px]" />
        <div className="flex items-center gap-2">
          <button type="button" className="rounded-md border border-[#e5e1d8] px-2.5 py-1 text-[14px] hover:border-[#c9a54c]"
            onClick={async () => { setErr(''); try { await onRerun(sql); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }}>重新執行</button>
          <span className="text-[13.5px] text-[#b42318]">{err}</span>
        </div>
      </details>
    </>
  );
  if (part === 'text') return <div className={card}>{textPart}</div>;
  if (part === 'detail') return <div className={card}>{detailPart}</div>;
  return <div className={card}>{textPart}{detailPart}</div>;
}

/* ------------------------------------------------------------ 面板 */
export const AiPanel: React.FC<{
  open: boolean;
  page?: boolean;
  inject?: { id: number; q: string } | null;
  onClose: () => void;
  tables: CatalogTable[];
  schools: SchoolInfo[];
  view: ViewContext | null;
}> = ({ open, page, inject, onClose, tables, schools, view }) => {
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyMode, setKeyMode] = useState<'pw' | 'key'>('pw');
  const [keyInput, setKeyInput] = useState('');
  const [remember, setRemember] = useState(true);
  const [sel, setSel] = useState<number | null>(null);
  const handled = useRef(0);
  const [keyErr, setKeyErr] = useState('');
  const [mkKey, setMkKey] = useState('');
  const [mkPw, setMkPw] = useState('');
  const [mkMsg, setMkMsg] = useState('');
  async function makeKeyFile() {
    setMkMsg('');
    if (!/^sk-\S{10,}$/.test(mkKey.trim())) return setMkMsg('金鑰格式不對，應以 sk- 開頭');
    if (mkPw.length < 12) return setMkMsg('團隊密碼至少 12 個字元（檔案公開在網站上，密碼太短容易被猜出）');
    const enc = await encryptKey(mkKey.trim(), mkPw);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(enc)], { type: 'application/json' }));
    a.download = 'ai_key.enc.json';
    a.click();
    setMkKey(''); setMkPw('');
    setMkMsg('已下載 ai_key.enc.json（只有加密後的內容）。把它交給網站管理者放進 data 資料夾，之後輸入團隊密碼即可。');
  }
  const [enc, setEnc] = useState<EncryptedKey | null>(null);
  const [convos, setConvos] = useState<Convo[]>(loadConvos);
  const [curId, setCurId] = useState<string | null>(null);
  const [pending, setPending] = useState<{ q: string; steps: string[] } | null>(null);
  const [q, setQ] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  // 面板寬度可拖曳左邊緣調整，記在瀏覽器
  const [width, setWidth] = useState<number>(() => Number(localStorage.getItem('udataAiWidth')) || 480);
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setWidth(Math.min(Math.max(window.innerWidth - ev.clientX, 360), Math.min(1100, window.innerWidth - 120)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.userSelect = '';
      setWidth((w) => { localStorage.setItem('udataAiWidth', String(w)); return w; });
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const cur = convos.find((c) => c.id === curId) || null;

  async function useKey(k: string, persist: boolean) {
    const { ids, preferred } = await listModels(k);
    setApiKey(k);
    setModels(ids);
    const saved = localStorage.getItem(MODEL_KEY);
    setModel(saved && ids.includes(saved) ? saved : preferred);
    keyStore.set(k, persist);
  }

  useEffect(() => {
    fetch(`${DATA_BASE_URL}/ai_key.enc.json`).then((r) => (r.ok ? r.json() : null)).then((j) => { setEnc(j); if (!j) setKeyMode('key'); }).catch(() => setKeyMode('key'));
    const k = keyStore.get();
    if (k) useKey(k, !!localStorage.getItem('udataKey')).catch(() => { keyStore.clear(); setKeyOpen(true); });
  }, []);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [cur?.turns.length, pending?.steps.length]);
  useEffect(() => setSel(null), [cur?.id, cur?.turns.length]);

  useEffect(() => {
    if (!inject || inject.id === handled.current) return;
    if (!apiKey) { setQ(inject.q); setKeyOpen(true); handled.current = inject.id; return; }
    handled.current = inject.id;
    setCurId(null);
    ask(inject.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inject, apiKey]);

  async function submitKey() {
    setKeyErr('');
    try {
      let k = keyInput.trim();
      if (keyMode === 'pw') {
        if (!enc) throw new Error('這個網站尚未設定團隊密碼，請改用自己的金鑰');
        try { k = await decryptKey(enc, keyInput); } catch { throw new Error('密碼不正確'); }
      } else if (!/^sk-\S{10,}$/.test(k)) throw new Error('金鑰格式不對，應以 sk- 開頭');
      await useKey(k, remember);
      setKeyInput('');
      setKeyOpen(false);
    } catch (e) {
      setKeyErr(e instanceof Error ? e.message : '連不上學校 AI 服務');
    }
  }

  function record(turn: Turn) {
    setConvos((prev) => {
      let list = [...prev];
      let c = list.find((x) => x.id === curId);
      if (!c) {
        c = { id: Date.now().toString(36), title: turn.q.slice(0, 40), at: new Date().toISOString(), turns: [] };
        list.unshift(c);
        setCurId(c.id);
      }
      const updated = { ...c, at: new Date().toISOString(), turns: [...c.turns, turn] };
      list = [updated, ...list.filter((x) => x.id !== c!.id)].slice(0, 40);
      saveConvos(list);
      return list;
    });
  }

  async function runSQL(sql: string, ids: string[], max = MAX_ROWS): Promise<Result> {
    const s = sql.trim().replace(/;+\s*$/, '');
    if (!/^(with|select)\b/i.test(s) || /;\s*\S/.test(s)) throw new Error('只能執行單一句 SELECT 查詢');
    const used = tables.filter((t) => ids.includes(t.id) || new RegExp(`(^|[^A-Za-z0-9_])"?${t.id}"?([^A-Za-z0-9_]|$)`).test(s));
    await duckdbEngine.prepareForAI(used, schools);
    const r = await duckdbEngine.runReadOnlyQuery(`SELECT * FROM (${s}) AS _q LIMIT ${max + 1}`);
    return { cols: r.columns, rows: r.rows.slice(0, max), truncated: r.rows.length > max };
  }

  async function ask(question: string) {
    const text = question.trim();
    if (!text || pending) return;
    if (!apiKey) { setKeyOpen(true); return; }
    setQ('');
    const steps: string[] = [];
    const step = (s: string) => { steps.push(s); setPending({ q: text, steps: [...steps] }); };
    const env: AskEnv = { apiKey, model, tables, schools, view, history: (cur?.turns || []).filter((t) => t.plan).map((t) => ({ q: t.q, sql: t.plan!.sql })) };
    try {
      step('判斷要查哪些報表…');
      const pick = await pickTables(text, env);
      if (!pick.tables.length) {
        record({ q: text, text: (pick.reason || '平台上沒有回答這個問題所需的資料。') + '\n可以在左側目錄搜尋相關指標，或換個說法再問。', at: now() });
        return;
      }
      step('使用報表：' + pick.tables.map((id) => tables.find((t) => t.id === id)?.cleanTitle || id).join('、'));
      const stat = isStatQuestion(text);
      step('撰寫查詢…');
      let plan = await writeSQL(text, pick.tables, env);
      let res: Result | null = null;
      for (let i = 0; i < 3; i++) {
        let msg: string | null = null;
        try {
          if (!plan.sql) throw new Error('回覆裡找不到 SQL');
          res = await runSQL(plan.sql, pick.tables, stat ? MAX_ROWS_STAT : MAX_ROWS);
          if (res.rows.length || i === 2) break;
          msg = '這個查詢執行成功但結果是 0 筆。請檢查：學校代碼、系所關鍵字是否太長、文字欄的值是否照「可能的值」書寫、年度是否存在。';
        } catch (e) {
          if (i === 2) throw new Error('AI 寫的查詢無法執行（' + (e instanceof Error ? e.message : String(e)) + '）。可以換個問法，或直接看左側的指標。');
          msg = '這個 SQL 執行失敗：' + (e instanceof Error ? e.message : String(e));
        }
        step('修正查詢…');
        plan = await writeSQL(text, pick.tables, env, { raw: plan.raw || '', msg: msg! });
      }
      if (stat && res!.rows.length) {
        step(`查到 ${res!.rows.length} 筆，用 Python 做統計計算…`);
        let code = await writePython(text, res!.cols, res!.rows, env);
        let out = { out: '', err: '' };
        for (let i = 0; i < 3; i++) {
          out = await runCode(res!.cols, res!.rows, code, step);
          if (!out.err) break;
          if (i < 2) { step('修正統計程式…'); code = await writePython(text, res!.cols, res!.rows, env, { code, err: out.err }); }
        }
        if (out.err) throw new Error('統計程式無法執行，可以換個問法。\n' + out.err.split('\n').slice(-2).join(' '));
        plan = { ...plan, py: { code, out: out.out } };
      }
      step(`整理說明…`);
      const ans = await explain(text, plan, res!.cols, res!.rows, res!.truncated, env);
      const { raw: _raw, ...cleanPlan } = plan;
      void _raw;
      record({ q: text, text: ans, plan: cleanPlan, res: { ...res!, rows: res!.rows.slice(0, 200) }, at: now() });
    } catch (e) {
      record({ q: text, text: '發生錯誤：' + (e instanceof Error ? e.message : String(e)), err: true, at: now() });
    } finally {
      setPending(null);
    }
  }

  async function rerun(turnIdx: number, sql: string) {
    const turn = cur!.turns[turnIdx];
    const res = await runSQL(sql, turn.plan!.tables);
    setConvos((prev) => {
      const list = prev.map((c) => (c.id !== cur!.id ? c : { ...c, turns: c.turns.map((t, i) => (i === turnIdx ? { ...t, plan: { ...t.plan!, sql }, res: { ...res, rows: res.rows.slice(0, 200) } } : t)) }));
      saveConvos(list);
      return list;
    });
  }

  const suggestions = view
    ? [`東海的${view.name}近幾年變化`, `${view.peer}${view.name}前 10 名`, `公立和私立學校的${view.name}有沒有顯著差異？`]
    : ['東海的新生註冊率和招生名額有沒有相關？', '公立和私立大學的新生註冊率有沒有顯著差異？', '東海大學近五年日間學士班新生註冊率', '全國一般大學的生師比排名，東海排第幾？', '社會工作學系在各校的在學學生數（最新學年度）'];

  if (!open) return null;
  return (
    <aside style={page ? undefined : { width: Math.min(width, window.innerWidth * 0.94) }}
      className={page ? 'fixed inset-x-0 bottom-0 top-14 z-20 flex flex-col overflow-y-auto bg-[#f4f2ee] lg:flex-row lg:overflow-hidden' : 'fixed inset-y-0 right-0 z-40 flex flex-col border-l border-[#e5e1d8] bg-[#faf9f6] shadow-[-12px_0_32px_rgba(31,51,80,0.18)]'} aria-label="AI 問答">
      {!page && <div onPointerDown={startDrag} title="拖曳調整寬度" onDoubleClick={() => { setWidth(480); localStorage.setItem('udataAiWidth', '480'); }}
        className="group absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize">
        <div className="mx-auto h-full w-[3px] bg-transparent transition-colors group-hover:bg-[#c9a54c]" />
        <div className="absolute top-1/2 left-0.5 h-10 w-2 -translate-y-1/2 rounded-full bg-[#c9c3b5] group-hover:bg-[#c9a54c]" />
      </div>}
      {page && (
        <div className="flex w-full shrink-0 flex-col gap-3 bg-[#1f3350] p-4 text-white lg:h-full lg:w-[276px] lg:overflow-hidden">
          <button type="button" onClick={() => setCurId(null)} className="flex items-center justify-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-[15.5px] font-semibold hover:bg-white/20"><Plus size={16} />新對話</button>
          <div className="flex items-center gap-2 text-[14.5px] text-white/75">
            <span className={`h-2 w-2 rounded-full ${apiKey ? 'bg-[#3ddc97]' : 'bg-[#ff6b6b]'}`} />
            {apiKey ? '學校 AI 已連線' : '尚未設定金鑰'}
            <button type="button" className="text-[#9cc4ff] hover:underline" onClick={() => setKeyOpen((v) => !v)}>{apiKey ? '變更' : '設定'}</button>
          </div>
          {models.length > 0 && (
            <label className="flex items-center gap-2 text-[14px] text-white/60">模型
              <select value={model} onChange={(e) => { setModel(e.target.value); localStorage.setItem(MODEL_KEY, e.target.value); }}
                className="min-w-0 flex-1 rounded-md border border-white/15 bg-white/10 px-2 py-1 text-[14px] text-white [&>option]:text-[#1f2937]">
                {models.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
          )}
          <div className="mt-1 text-[14px] text-white/55">對話紀錄</div>
          <div className="sidebar-scroll max-h-40 min-h-0 space-y-1 overflow-y-auto lg:max-h-none lg:flex-1">
            {convos.length === 0 && <div className="px-1 text-[14px] text-white/40">還沒有對話</div>}
            {convos.map((c) => (
              <button key={c.id} type="button" onClick={() => setCurId(c.id)}
                className={`block w-full rounded-lg px-3 py-2 text-left text-[14.5px] leading-snug ${c.id === curId ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10'}`}>
                <span className="block truncate">{c.title}</span>
                <span className="text-[12.5px] text-white/45">{new Date(c.at).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' })}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={page ? 'flex min-h-0 min-w-0 flex-1 flex-col px-4 pb-5 pt-6 sm:px-8 sm:pt-7 lg:h-full' : 'contents'}>
      <div className={page ? 'flex min-h-[640px] w-full flex-1 flex-col lg:min-h-0' : 'contents'}>
      {page && (
        <header className="space-y-3 pb-4">
          <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]">
            <span>分析工具</span><ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" /><span className="font-medium text-[#1f3350]">AI 問答</span>
          </div>
          <h1 className="font-serif-tc text-[24px] font-bold tracking-tight text-[#1f3350] sm:text-[30px]">AI 問答</h1>
        </header>
      )}
      {!page && <div className="flex items-center gap-2 border-b border-[#e5e1d8] bg-white px-4 py-3">
        <span className="font-serif-tc text-[18.5px] font-bold text-[#1f3350] whitespace-nowrap">✦ AI 問答</span>
        <select value={curId || ''} onChange={(e) => setCurId(e.target.value || null)} title="對話紀錄"
          className="min-w-0 flex-1 rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-2 py-1 text-[14.5px] text-[#1f3350]">
          <option value="">{cur ? '回到新對話' : '新對話'}</option>
          {convos.map((c) => <option key={c.id} value={c.id}>{new Date(c.at).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' })}　{c.title}</option>)}
        </select>
        <button type="button" title="開新對話" onClick={() => setCurId(null)} className="rounded-lg border border-[#e5e1d8] p-1.5 text-[#1f3350] hover:border-[#c9a54c]"><Plus size={16} /></button>
        {!page && <button type="button" title="收合（Esc）" onClick={onClose} className="rounded-lg border border-[#e5e1d8] p-1.5 text-[#1f3350] hover:border-[#c9a54c]"><ChevronRight size={16} /></button>}
      </div>}
      {!page && <div className="flex items-center gap-2 border-b border-[#e5e1d8] bg-[#f4f2ee] px-4 py-1.5 text-[14.5px] text-[#64748b]">
        <span className={`h-2 w-2 rounded-full ${apiKey ? 'bg-[#1b9e62]' : 'bg-[#d64545]'}`} />
        {apiKey ? '學校 AI 已連線' : '尚未設定金鑰'}
        <button type="button" className="text-[#1f6bd1] hover:underline" onClick={() => setKeyOpen((v) => !v)}>{apiKey ? '變更' : '設定'}</button>
        {models.length > 0 && (
          <label className="ml-auto flex items-center gap-1">模型
            <select value={model} onChange={(e) => { setModel(e.target.value); localStorage.setItem(MODEL_KEY, e.target.value); }}
              className="max-w-[120px] rounded-md border border-[#e5e1d8] bg-white px-1 py-0.5 text-[14px]">
              {models.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
        )}
      </div>}

      {keyOpen && (
        <div className={page ? 'fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-24' : 'contents'} onClick={page ? () => setKeyOpen(false) : undefined}>
        <div onClick={(e) => e.stopPropagation()} className={`border-[#e5e1d8] bg-white px-4 py-3 text-[15.5px] ${page ? 'w-full max-w-xl rounded-2xl border p-5 shadow-2xl' : 'border-b'}`}>
          {page && <div className="mb-3 flex items-center justify-between"><span className="font-serif-tc text-[18px] font-bold text-[#1f3350]">設定學校 AI 金鑰</span><button type="button" onClick={() => setKeyOpen(false)} className="rounded-md px-2 py-0.5 text-[20px] leading-none text-[#64748b] hover:bg-[#f4f2ee]" aria-label="關閉">×</button></div>}
          <div className="mb-2 flex gap-1.5">
            {(['pw', 'key'] as const).map((m) => (
              <button key={m} type="button" onClick={() => setKeyMode(m)} disabled={m === 'pw' && !enc}
                className={`flex-1 rounded-lg border px-2 py-1 ${keyMode === m ? 'border-[#1f3350] bg-[#1f3350] text-white' : 'border-[#e5e1d8] text-[#475569]'} disabled:opacity-40`}>
                {m === 'pw' ? '團隊密碼' : '自己的金鑰'}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input type="password" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submitKey()}
              placeholder={keyMode === 'pw' ? '輸入團隊密碼' : '學校 LLM API 金鑰（sk- 開頭）'} autoComplete="off"
              className="min-w-0 flex-1 rounded-lg border border-[#e5e1d8] px-3 py-1.5" />
            <button type="button" onClick={submitKey} className="inline-flex items-center gap-1 rounded-lg bg-[#1f3350] px-3 py-1.5 font-semibold text-white"><KeyRound size={14} />確定</button>
          </div>
          <label className="mt-2 flex items-center gap-2 text-[14.5px] text-[#64748b]">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> 在這台電腦記住（公用電腦請勿勾選）
          </label>
          {apiKey && <button type="button" className="mt-1 text-[14px] text-[#b42318] hover:underline" onClick={() => { keyStore.clear(); setApiKey(null); setModels([]); }}>清除金鑰</button>}
          {keyErr && <div className="mt-1 text-[14.5px] text-[#b42318]">{keyErr}</div>}
          <details className="mt-2 text-[14.5px] text-[#475569]">
            <summary className="cursor-pointer text-[#1f6bd1]">不想記金鑰？改用「團隊密碼」（管理者設定一次）</summary>
            <div className="mt-2 space-y-2 rounded-lg bg-[#faf9f6] p-3">
              <p className="text-[13.5px] text-[#64748b]">輸入金鑰和你自己決定的團隊密碼，會在你的瀏覽器內加密成一個檔案；之後大家只要輸入團隊密碼，不用再記金鑰。金鑰與密碼不會傳出去。</p>
              <input type="password" value={mkKey} onChange={(e) => setMkKey(e.target.value)} placeholder="學校 LLM API 金鑰（sk- 開頭）" autoComplete="off" className="w-full rounded-lg border border-[#e5e1d8] px-3 py-1.5" />
              <input type="password" value={mkPw} onChange={(e) => setMkPw(e.target.value)} placeholder="團隊密碼（至少 12 字元）" autoComplete="new-password" className="w-full rounded-lg border border-[#e5e1d8] px-3 py-1.5" />
              <button type="button" onClick={makeKeyFile} className="rounded-lg border border-[#1f3350] px-3 py-1 font-semibold text-[#1f3350] hover:bg-[#1f3350] hover:text-white">產生加密檔</button>
              {mkMsg && <div className="text-[13.5px] text-[#475569]">{mkMsg}</div>}
            </div>
          </details>
          <div className="mt-1 text-[13.5px] text-[#94a3b8]">金鑰只存在你的瀏覽器；向圖資處申請學校 LLM API 金鑰，或向校務研究組索取團隊密碼。</div>
        </div>
        </div>
      )}

      <div className={`flex min-h-0 flex-1 ${page ? 'flex-col gap-4 md:flex-row' : ''}`}><div className={`flex min-h-0 flex-col ${page ? 'min-h-[480px] w-full overflow-hidden rounded-2xl border border-[#e5e1d8] bg-white shadow-[0_2px_12px_rgba(31,51,80,0.04)] md:w-[420px] md:shrink-0 lg:w-[460px]' : 'flex-1'}`}><div ref={scroller} className="table-scroll flex-1 overflow-y-auto"><div className="space-y-4 px-4 py-4">
        {!cur && !pending && (
          <div className="rounded-xl border border-[#e5e1d8] bg-white p-4">
            {view && <p className="mb-2 text-[15px] text-[#64748b]">目前畫面：<b className="text-[#1f3350]">{view.name}</b>（{view.level}・{view.year}・{view.peer}），直接問「那私立的呢？」也可以。</p>}
            <div className="mb-3 flex flex-wrap gap-2 text-[14.5px]">
              {['查資料・排名', '趨勢圖', '統計分析：相關・回歸・差異・趨勢檢定'].map((t) => (
                <span key={t} className="rounded-full border border-[#c9a54c]/60 bg-[#faf6ec] px-3 py-1 font-medium text-[#1f3350]">{t}</span>
              ))}
            </div>
            <p className="mb-1.5 font-serif-tc text-[16.5px] font-bold text-[#1f3350]">可以這樣問</p>
            <ul className="space-y-1.5 text-[16px]">
              {suggestions.map((s) => <li key={s}><button type="button" onClick={() => ask(s)} className="text-left text-[#1f3350] hover:text-[#1f6bd1] hover:underline">・{s}</button></li>)}
            </ul>
            {!apiKey && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-[#fff6ee] px-3 py-2 text-[15px] text-[#8a4b12]">
                需要學校 AI 金鑰才能提問
                <button type="button" onClick={() => setKeyOpen(true)} className="rounded-md bg-[#1f3350] px-2.5 py-1 font-semibold text-white">設定金鑰</button>
              </div>
            )}
          </div>
        )}
        {cur?.turns.map((t, i) => {
          const on = page && (sel ?? cur.turns.length - 1) === i;
          return (
            <div key={i} className="space-y-2">
              <div className="flex justify-end"><div className="max-w-[88%] rounded-2xl rounded-br-sm bg-[#1f3350] px-3.5 py-2 text-[16px] font-medium text-white">{t.q}</div></div>
              {page ? (
                <>
                  <div onClick={() => setSel(i)} className={`cursor-pointer rounded-xl ${on ? 'ring-2 ring-[#c9a54c]' : ''}`}>
                    <ResultCard turn={t} tables={tables} onRerun={(sql) => rerun(i, sql)} part="text" />
                  </div>
                  {t.plan && <div className="md:hidden"><ResultCard turn={t} tables={tables} onRerun={(sql) => rerun(i, sql)} part="detail" /></div>}
                </>
              ) : (
                <ResultCard turn={t} tables={tables} onRerun={(sql) => rerun(i, sql)} />
              )}
            </div>
          );
        })}
        {pending && (
          <div className="space-y-2">
            <div className="flex justify-end"><div className="max-w-[88%] rounded-2xl rounded-br-sm bg-[#1f3350] px-3.5 py-2 text-[16px] font-medium text-white">{pending.q}</div></div>
            <div className="rounded-xl border border-[#e5e1d8] bg-white p-3 text-[15px] text-[#64748b]">
              {pending.steps.map((s, i) => <div key={i}>{i === pending.steps.length - 1 ? '○' : '●'} {s}</div>)}
            </div>
          </div>
        )}
      </div></div>

      <div className="border-t border-[#e5e1d8] bg-white px-4 pb-3 pt-2.5">
        <div className={`flex items-end gap-2 rounded-xl border-2 border-[#d9d4c7] bg-white p-1.5 focus-within:border-[#1f3350]`}>
          <textarea value={q} rows={1} onChange={(e) => setQ(e.target.value)} placeholder={page ? '直接用白話問：例如「東海的新生註冊率和招生名額有沒有相關？」' : '問目前這個指標，或任何問題'}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(q); } }}
            className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[16.5px] outline-none" />
          <button type="button" onClick={() => ask(q)} disabled={!!pending} className="inline-flex items-center gap-1 rounded-lg bg-[#1f3350] px-3.5 py-2 text-[15.5px] font-semibold text-white disabled:opacity-50"><Send size={14} />送出</button>
        </div>
        <div className="mt-1 text-[13.5px] text-[#94a3b8]">AI 可能出錯，重要數字請核對資料表</div>
      </div>
      </div>
      {page && (
        <div className="table-scroll hidden min-w-0 flex-1 overflow-y-auto rounded-2xl border border-[#e5e1d8] bg-white p-5 shadow-[0_2px_12px_rgba(31,51,80,0.04)] md:block">
          {cur && cur.turns.length > 0 && cur.turns[sel ?? cur.turns.length - 1]?.plan ? (
            <div>
              <ResultCard turn={cur.turns[sel ?? cur.turns.length - 1]} tables={tables} onRerun={(sql) => rerun(sel ?? cur.turns.length - 1, sql)} part="detail" />
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-[16px] text-[#94a3b8]">提問後，圖表、統計計算與資料表會顯示在這裡</div>
          )}
        </div>
      )}
      </div>
      </div>
      </div>
    </aside>
  );
};

