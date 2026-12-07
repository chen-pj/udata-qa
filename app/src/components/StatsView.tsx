import React, { useEffect, useMemo, useState } from 'react';
import type { CatalogColumn, CatalogTable, PeerGroupKey, SchoolInfo } from '../types';
import { duckdbEngine } from '../services/duckdbService';
import { runAnalysis, type AnalysisResult } from '../services/pyService';
import { EChart } from './EChart';
import { PEER_GROUP_OPTIONS, filterSchoolsByPeerGroup, getMetricColumns, isRateColumn } from '../utils/catalogUtils';

type Kind = 'trend' | 'diff' | 'corr' | 'reg';
const KINDS: { key: Kind; label: string; hint: string }[] = [
  { key: 'trend', label: '趨勢分析', hint: '近年在上升還是下降？和同類學校比較快還是慢？' },
  { key: 'diff', label: '差異分析', hint: '公私立、不同地區有沒有差？前後兩年有沒有變？' },
  { key: 'corr', label: '相關係數', hint: '兩個指標是不是一起變高或變低？' },
  { key: 'reg', label: '回歸', hint: '用幾個指標去解釋另一個指標，本校比預期好還是差？' },
];

interface Props {
  ready: boolean;
  tables: CatalogTable[];
  schools: SchoolInfo[];
  focusSchoolCode: string;
  focusSchoolName: string;
}

const orange = '#e07a2e';
const blue = '#2f80ed';

function chartOption(c: AnalysisResult['chart']): { option: Record<string, unknown>; height: number } | null {
  if (!c) return null;
  const axisStyle = { axisLabel: { color: '#64748b', fontSize: 13 }, nameTextStyle: { color: '#64748b', fontSize: 13 } };
  if (c.type === 'trend') {
    const years: number[] = [...new Set<number>(c.series.flatMap((s: { years: number[] }) => s.years))].sort((a, b) => a - b);
    const colors = [orange, blue];
    return {
      height: 320,
      option: {
        grid: { left: 56, right: 24, top: 36, bottom: 36 },
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { fontSize: 13 } },
        xAxis: { type: 'category', data: years.map(String), ...axisStyle },
        yAxis: { type: 'value', scale: true, ...axisStyle },
        series: c.series.flatMap((s: { name: string; years: number[]; values: number[]; fit: number[] }, i: number) => [
          { name: s.name, type: 'line', symbolSize: 8, lineStyle: { width: 3 }, itemStyle: { color: colors[i] }, data: years.map((y) => { const k = s.years.indexOf(y); return k < 0 ? null : s.values[k]; }) },
          { name: `${s.name}（趨勢線）`, type: 'line', symbol: 'none', lineStyle: { type: 'dashed', width: 2 }, itemStyle: { color: colors[i] }, data: years.map((y) => { const k = s.years.indexOf(y); return k < 0 ? null : s.fit[k]; }) },
        ]),
      },
    };
  }
  if (c.type === 'scatter' || c.type === 'resid') {
    const pts = c.points as { name: string; x: number; y: number; me: boolean }[];
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const diag = c.type === 'resid' ? [[Math.min(...xs, ...ys), Math.min(...xs, ...ys)], [Math.max(...xs, ...ys), Math.max(...xs, ...ys)]] : c.line;
    return {
      height: 380,
      option: {
        grid: { left: 64, right: 24, top: 24, bottom: 52 },
        tooltip: { formatter: (p: { data: { name?: string; value: number[] } }) => (p.data.name ? `${p.data.name}<br/>${p.data.value[0].toLocaleString()}、${p.data.value[1].toLocaleString()}` : '') },
        xAxis: { type: 'value', name: c.xlabel, nameLocation: 'middle', nameGap: 30, scale: true, ...axisStyle },
        yAxis: { type: 'value', name: c.ylabel, nameLocation: 'middle', nameGap: 46, scale: true, ...axisStyle },
        series: [
          { type: 'scatter', symbolSize: 9, itemStyle: { color: '#8aa0bd', opacity: 0.75 }, data: pts.filter((p) => !p.me).map((p) => ({ name: p.name, value: [p.x, p.y] })) },
          { type: 'scatter', symbolSize: 16, itemStyle: { color: orange }, z: 5, data: pts.filter((p) => p.me).map((p) => ({ name: `★ ${p.name}`, value: [p.x, p.y] })) },
          { type: 'line', symbol: 'none', lineStyle: { color: '#1f3350', type: 'dashed', width: 2 }, data: diag, silent: true },
        ],
      },
    };
  }
  if (c.type === 'groups') {
    const names = (c.groups as { name: string }[]).map((g) => g.name);
    const jitter = (i: number, n: number) => (((i * 9301 + 49297) % 233280) / 233280 - 0.5) * 0.5 * Math.min(1, 12 / Math.max(n, 1) + 0.3);
    return {
      height: 340,
      option: {
        grid: { left: 56, right: 24, top: 24, bottom: 40 },
        tooltip: { formatter: (p: { data: { name?: string; value: number[] } }) => (p.data.name ? `${p.data.name}<br/>${p.data.value[1].toLocaleString()}` : '') },
        xAxis: { type: 'category', data: names, ...axisStyle },
        yAxis: { type: 'value', scale: true, ...axisStyle },
        series: [
          { type: 'scatter', symbolSize: 9, itemStyle: { color: '#8aa0bd', opacity: 0.7 }, data: (c.groups as { values: number[] }[]).flatMap((g, gi) => g.values.map((v, i) => [gi + jitter(i, g.values.length), v])) },
          ...(c.mine?.value != null && names.includes(c.mine.group)
            ? [{ type: 'scatter', symbolSize: 18, z: 5, itemStyle: { color: orange }, data: [{ name: '★ 本校', value: [names.indexOf(c.mine.group), c.mine.value] }] }]
            : []),
          { type: 'line', symbol: 'diamond', symbolSize: 12, lineStyle: { width: 0 }, itemStyle: { color: '#1f3350' }, data: (c.groups as { values: number[] }[]).map((g) => g.values.reduce((a, b) => a + b, 0) / g.values.length) },
        ].map((s) => ((s as { type: string }).type === 'scatter' ? { ...s, xAxisIndex: 0 } : s)),
      },
    };
  }
  if (c.type === 'hist') {
    const v: number[] = c.values;
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    const k = Math.min(15, Math.max(6, Math.round(Math.sqrt(v.length))));
    const w = (hi - lo) / k || 1;
    const bins = Array.from({ length: k }, () => 0);
    v.forEach((x) => { bins[Math.min(k - 1, Math.floor((x - lo) / w))]++; });
    const mineBin = c.mine == null ? -1 : Math.min(k - 1, Math.floor((c.mine - lo) / w));
    return {
      height: 300,
      option: {
        grid: { left: 48, right: 24, top: 16, bottom: 52 },
        tooltip: {},
        xAxis: { type: 'category', name: c.label, nameLocation: 'middle', nameGap: 34, data: bins.map((_, i) => (lo + w * i).toFixed(1)), ...axisStyle },
        yAxis: { type: 'value', name: '學校數', ...axisStyle },
        series: [{ type: 'bar', data: bins.map((n, i) => ({ value: n, itemStyle: { color: i === mineBin ? orange : '#8aa0bd' } })) }],
      },
    };
  }
  return null;
}

export function StatsView({ ready, tables, schools, focusSchoolCode, focusSchoolName }: Props) {
  const [kind, setKind] = useState<Kind>('trend');
  const [tableId, setTableId] = useState('stat_university_registration_rate');
  const [yName, setYName] = useState('');
  const [xNames, setXNames] = useState<string[]>([]);
  const [peer, setPeer] = useState<PeerGroupKey>('general');
  const [by, setBy] = useState('設立別');
  const [diffMode, setDiffMode] = useState<'group' | 'years'>('group');
  const [year, setYear] = useState('');
  const [yearA, setYearA] = useState('');
  const [yearB, setYearB] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [busy, setBusy] = useState(false);

  const usable = useMemo(
    () => tables.filter((t) => t.levelLabel === '全校' && t.time_col && getMetricColumns(t).length > 0),
    [tables],
  );
  const table = usable.find((t) => t.id === tableId) || usable[0] || null;
  const metricCols = useMemo<CatalogColumn[]>(() => (table ? getMetricColumns(table) : []), [table]);
  const yCol = metricCols.find((c) => c.name === yName) || metricCols[metricCols.length - 1] || null;
  const xCols = metricCols.filter((c) => xNames.includes(c.name) && c.name !== yCol?.name);
  const years = useMemo(() => [...(table?.years || [])].map(String).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, ''))), [table]);
  const byCat = useMemo(() => {
    const m = new Map<string, CatalogTable[]>();
    usable.forEach((t) => m.set(t.category, [...(m.get(t.category) || []), t]));
    return [...m.entries()];
  }, [usable]);

  useEffect(() => {
    setResult(null);
    setError('');
    setXNames([]);
    setYName('');
  }, [tableId]);
  useEffect(() => {
    if (years.length) {
      setYear(years[years.length - 1]);
      setYearB(years[years.length - 1]);
      setYearA(years[Math.max(0, years.length - 2)]);
    }
  }, [years]);
  useEffect(() => setResult(null), [kind, diffMode]);

  const peerSchools = useMemo(() => filterSchoolsByPeerGroup(schools, peer), [schools, peer]);
  const need = kind === 'corr' ? 1 : kind === 'reg' ? 1 : 0;
  const canRun = ready && !!table && !!yCol && xCols.length >= need && !busy && (kind !== 'corr' || xCols.length === 1);

  const run = async () => {
    if (!table || !yCol) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setStatus('整理資料…');
      const codes = [...new Set([...peerSchools.map((s) => s.code), focusSchoolCode])];
      const cols = [yCol, ...xCols];
      const panel = await duckdbEngine.queryPanel({ table, cols, codes });
      const info = new Map(schools.map((s) => [s.code, s]));
      const rows = panel.map((r) => {
        const s = info.get(r.c);
        return { c: r.c, n: s?.name || r.c, y: r.y, g: { 設立別: s?.ownership || '', 區域: s?.region || '', 學校類別: s?.schoolType || '' }, v: r.v };
      });
      const num = (s: string) => Number(s.replace(/\D/g, ''));
      const unit = isRateColumn(yCol) && (yCol.unit || '').includes('%') ? ' 個百分點' : yCol.unit && !isRateColumn(yCol) ? ` ${yCol.unit}` : '';
      const params: Record<string, unknown> = { y: yCol.name, xs: xCols.map((c) => c.name), unit };
      if (kind === 'diff') Object.assign(params, diffMode === 'years' ? { mode: 'years', yearA: num(yearA), yearB: num(yearB) } : { mode: 'group', by, year: num(year) });
      if (kind === 'corr' || kind === 'reg') params.year = num(year);
      const res = await runAnalysis({ kind, rows, focus: focusSchoolCode, params }, setStatus);
      setResult(res);
      setStatus('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  const sel = 'rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[15px] text-[#1f3350] focus:border-[#c9a54c] focus:outline-none';
  const lab = 'text-[14.5px] font-medium text-[#64748b]';
  const co = result ? chartOption(result.chart) : null;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="font-serif-tc text-[26px] font-bold text-[#1f3350] sm:text-[30px]">統計分析</h1>
        <p className="mt-1 text-[15px] text-[#64748b]">選指標、選分析方法，由 Python（scipy、statsmodels）在你的瀏覽器內計算，資料不會傳出去。</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {KINDS.map((k) => (
          <button key={k.key} type="button" onClick={() => setKind(k.key)}
            className={`rounded-xl border p-4 text-left transition-colors ${kind === k.key ? 'border-[#1f3350] bg-[#1f3350] text-white' : 'border-[#e5e1d8] bg-white hover:border-[#c9a54c]'}`}>
            <div className="text-[17px] font-bold">{k.label}</div>
            <div className={`mt-1 text-[14px] leading-snug ${kind === k.key ? 'text-white/75' : 'text-[#64748b]'}`}>{k.hint}</div>
          </button>
        ))}
      </div>

      <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <label className={lab}>報表</label>
          <select value={table?.id || ''} onChange={(e) => setTableId(e.target.value)} className={`${sel} max-w-[420px]`}>
            {byCat.map(([cat, ts]) => (
              <optgroup key={cat} label={cat}>
                {ts.map((t) => <option key={t.id} value={t.id}>{t.cleanTitle}</option>)}
              </optgroup>
            ))}
          </select>
          <label className={lab}>{kind === 'reg' || kind === 'corr' ? '要解釋的指標（Y）' : '指標'}</label>
          <select value={yCol?.name || ''} onChange={(e) => setYName(e.target.value)} className={`${sel} max-w-[360px]`}>
            {metricCols.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
        </div>

        {(kind === 'corr' || kind === 'reg') && (
          <div className="mt-3">
            <div className={lab}>{kind === 'corr' ? '另一個指標（X，選 1 個）' : '用來解釋的指標（X，可多選）'}</div>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {metricCols.filter((c) => c.name !== yCol?.name).map((c) => {
                const on = xNames.includes(c.name);
                return (
                  <button key={c.name} type="button"
                    onClick={() => setXNames((p) => (kind === 'corr' ? (on ? [] : [c.name]) : on ? p.filter((n) => n !== c.name) : [...p, c.name]))}
                    className={`rounded-full border px-3 py-1 text-[14px] ${on ? 'border-[#2f80ed] bg-[#eaf2fe] text-[#1f3350]' : 'border-[#e5e1d8] bg-white text-[#475569] hover:border-[#c9a54c]'}`}>
                    {on ? '✓ ' : ''}{c.name}
                  </button>
                );
              })}
              {metricCols.length < 2 && <span className="text-[14px] text-[#94a3b8]">這張報表只有一個數值欄位，請換一張報表。</span>}
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
          <label className={lab}>比較的學校</label>
          <select value={peer} onChange={(e) => setPeer(e.target.value as PeerGroupKey)} className={sel}>
            {PEER_GROUP_OPTIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>

          {kind === 'diff' && (
            <>
              <label className={lab}>比較方式</label>
              <select value={diffMode} onChange={(e) => setDiffMode(e.target.value as 'group' | 'years')} className={sel}>
                <option value="group">學校分組（公私立、地區…）</option>
                <option value="years">前後兩個年度</option>
              </select>
              {diffMode === 'group' && (
                <>
                  <label className={lab}>分組依據</label>
                  <select value={by} onChange={(e) => setBy(e.target.value)} className={sel}>
                    <option>設立別</option><option>區域</option><option>學校類別</option>
                  </select>
                </>
              )}
            </>
          )}
          {(kind === 'corr' || kind === 'reg' || (kind === 'diff' && diffMode === 'group')) && (
            <>
              <label className={lab}>學年度</label>
              <select value={year} onChange={(e) => setYear(e.target.value)} className={sel}>
                {years.map((y) => <option key={y}>{y}</option>)}
              </select>
            </>
          )}
          {kind === 'diff' && diffMode === 'years' && (
            <>
              <label className={lab}>從</label>
              <select value={yearA} onChange={(e) => setYearA(e.target.value)} className={sel}>{years.map((y) => <option key={y}>{y}</option>)}</select>
              <label className={lab}>到</label>
              <select value={yearB} onChange={(e) => setYearB(e.target.value)} className={sel}>{years.map((y) => <option key={y}>{y}</option>)}</select>
            </>
          )}
          <button type="button" disabled={!canRun} onClick={run}
            className="ml-auto rounded-full bg-[#1f3350] px-6 py-2 text-[16px] font-medium text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? '分析中…' : '執行分析'}
          </button>
        </div>
        <p className="mt-3 text-[13.5px] text-[#94a3b8]">只列出「全校」層級、有學年度的報表；本校是 {focusSchoolName}，圖上以橘色標示。第一次執行需下載 Python 和統計套件（約 40～60MB），之後瀏覽器會快取。</p>
      </section>

      {status && <div className="rounded-xl bg-[#faf9f6] px-4 py-3 text-[14.5px] text-[#475569]">{status}</div>}
      {error && <div className="rounded-xl border border-[#e07a2e]/40 bg-[#e07a2e]/10 px-4 py-3 text-[14.5px] text-[#9a4a12]">{error}</div>}

      {result && (
        <section className="space-y-4 rounded-2xl border border-[#e5e1d8] bg-white p-5 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
          <h2 className="text-[20px] font-bold leading-snug text-[#1f3350]">{result.title}</h2>
          <ul className="space-y-1.5 rounded-xl bg-[#faf9f6] px-4 py-3 text-[15.5px] text-[#334155]">
            {result.bullets.map((b) => (
              <li key={b} className="flex gap-2"><span className="text-[#c9a54c]">●</span><span>{b}</span></li>
            ))}
          </ul>
          {co && <EChart option={co.option} height={co.height} />}
          {result.tables.map((t) => (
            <div key={t.title} className="overflow-x-auto">
              <div className="mb-1 text-[14.5px] font-medium text-[#64748b]">{t.title}</div>
              <table className="w-full min-w-[480px] border-collapse text-[14.5px]">
                <thead>
                  <tr className="bg-[#eef3fa] text-left text-[#1f3350]">{t.head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {t.rows.map((r, i) => (
                    <tr key={i} className="border-b border-[#f0ede6]">{r.map((c, j) => <td key={j} className="px-3 py-2 tabular-nums text-[#334155]">{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {result.notes.map((n) => <p key={n} className="text-[13.5px] leading-relaxed text-[#94a3b8]">※ {n}</p>)}
        </section>
      )}
    </div>
  );
}
