import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CatalogColumn, CatalogTable, ExtraFilter, SchoolInfo } from '../types';
import { duckdbEngine } from '../services/duckdbService';
import { findSchools } from '../services/aiService';
import { formatMetricValue, isRateColumn } from '../utils/catalogUtils';

/** 自選學校逐年比較：4 條線以內畫折線圖（數值標在線尾），超過改用熱力圖 */

const MAX_PICK = 10;
const LINE_MAX = 4;
const FOCUS_COLOR = '#e07a2e';
const PALETTE = ['#2f80ed', '#1f3350', '#2a9d8f', '#c9a54c', '#8e6cc9', '#5a7da8', '#d1495b'];
const STORE_KEY = 'udataPicked';

const short = (n: string) => n.replace(/^.*學校財團法人/, '').replace(/^國立/, '');

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Series {
  key: string;
  code: string;
  label: string;
  isFocus: boolean;
  color: string;
  values: (number | null)[];
}

interface Props {
  ready: boolean;
  schools: SchoolInfo[];
  table: CatalogTable | null;
  metric: CatalogColumn | null;
  focusSchoolCode: string;
  focusSchoolName: string;
  department?: string;
  extra: ExtraFilter[];
  /** 系所層級但沒指定系所：各校平均沒有意義，請使用者先輸入系名 */
  needDept: boolean;
  scopeNote?: string;
}

export function SchoolCompare(props: Props) {
  const { ready, schools, table, metric, focusSchoolCode, focusSchoolName, department, extra, needDept, scopeNote } = props;
  const [picked, setPicked] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(picked));
    } catch {
      /* 無痕模式等情況存不了，不影響使用 */
    }
  }, [picked]);

  const [q, setQ] = useState('');
  const [region, setRegion] = useState('');
  const [own, setOwn] = useState('');
  const [kind, setKind] = useState('');
  const [result, setResult] = useState<{ years: string[]; series: { code: string; dept?: string; values: (number | null)[] }[] }>({ years: [], series: [] });
  const [loading, setLoading] = useState(false);

  const byCode = useMemo(() => new Map(schools.map((s) => [s.code, s])), [schools]);
  const others = picked.filter((c) => c !== focusSchoolCode);
  const codes = useMemo(() => [focusSchoolCode, ...others], [focusSchoolCode, others.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (code: string) =>
    setPicked((p) => (p.includes(code) || code === focusSchoolCode || p.length >= MAX_PICK ? p : [...p, code]));
  const remove = (code: string) => setPicked((p) => p.filter((c) => c !== code));

  // 候選學校：輸入文字（可用簡稱，例：逢甲、中原）或地區／公私立／類別篩選
  const filtering = !!(q.trim() || region || own || kind);
  const candidates = useMemo(() => {
    if (!filtering) return [];
    let list = schools.filter((s) => s.schoolType !== '宗教研修學院');
    const t = q.trim();
    if (t) {
      const hit = new Set(findSchools(t, schools).map((s) => s.code));
      list = list.filter((s) => hit.has(s.code) || s.name.includes(t));
    }
    if (region) list = list.filter((s) => s.region === region);
    if (own) list = list.filter((s) => s.ownership === own);
    if (kind) list = list.filter((s) => s.schoolType === kind);
    return list.filter((s) => s.code !== focusSchoolCode);
  }, [filtering, schools, q, region, own, kind, focusSchoolCode]);

  useEffect(() => {
    if (!ready || !table || !metric || needDept || others.length === 0) {
      setResult({ years: [], series: [] });
      return;
    }
    let cancelled = false;
    setLoading(true);
    duckdbEngine
      .queryPickedSeries({ table, metricCol: metric, codes, department, extra })
      .then((r) => !cancelled && setResult(r))
      .catch(() => !cancelled && setResult({ years: [], series: [] }))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ready, table, metric, codes, department, extra, needDept, others.length]);

  const series: Series[] = useMemo(() => {
    let ci = 0;
    return result.series.map((s) => {
      const isFocus = s.code === focusSchoolCode;
      const name = short(byCode.get(s.code)?.name || (isFocus ? focusSchoolName : s.code));
      return {
        key: `${s.code}|${s.dept || ''}`,
        code: s.code,
        label: s.dept ? `${name}｜${s.dept}` : name,
        isFocus,
        color: isFocus ? FOCUS_COLOR : PALETTE[ci++ % PALETTE.length],
        values: s.values,
      };
    });
  }, [result, focusSchoolCode, focusSchoolName, byCode]);

  const years = result.years;
  const useLines = series.length > 0 && series.length <= LINE_MAX;
  const fmt = (v: number | null) => formatMetricValue(v, metric || undefined);
  const yr = (y: string) => y.replace(/[^\d]/g, '');
  const insight = useMemo(() => buildInsight(series, years, metric, fmt, yr), [series, years, metric]); // eslint-disable-line react-hooks/exhaustive-deps

  const chip = 'rounded-full border px-3 py-1 text-[14px] transition-colors';
  const on = 'border-[#1f3350] bg-[#1f3350] text-white';
  const off = 'border-[#e5e1d8] bg-white text-[#475569] hover:border-[#c9a54c]';
  const Toggle = ({ v, cur, set }: { v: string; cur: string; set: (x: string) => void }) => (
    <button type="button" onClick={() => set(cur === v ? '' : v)} className={`${chip} ${cur === v ? on : off}`}>
      {v}
    </button>
  );

  return (
    <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5 sm:p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[18px] font-bold text-[#1f3350]">
          比較特定學校 <span className="ml-1 text-[14px] font-normal text-[#94a3b8]">最多 {MAX_PICK} 校，看近五年變化</span>
        </h2>
        {others.length > 0 && (
          <button type="button" onClick={() => setPicked([])} className="text-[14px] text-[#64748b] underline-offset-2 hover:underline">
            清除全部
          </button>
        )}
      </div>

      {/* 已選學校 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full px-3 py-1 text-[14px] font-medium text-white" style={{ background: FOCUS_COLOR }}>
          ★ {short(focusSchoolName)}
        </span>
        {others.map((c) => (
          <span key={c} className="inline-flex items-center gap-1 rounded-full border border-[#cfd8e6] bg-[#f5f8fc] px-3 py-1 text-[14px] text-[#1f3350]">
            {short(byCode.get(c)?.name || c)}
            <button type="button" aria-label="移除" onClick={() => remove(c)} className="ml-0.5 text-[#94a3b8] hover:text-[#e07a2e]">
              ×
            </button>
          </span>
        ))}
      </div>

      {/* 挑學校 */}
      <div className="mt-3 rounded-xl border border-[#f0ede6] bg-[#faf9f6] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && candidates.length === 1) {
                add(candidates[0].code);
                setQ('');
              }
            }}
            placeholder="輸入校名或簡稱（例：逢甲、中原）"
            className="min-w-[240px] flex-1 rounded-lg border border-[#e5e1d8] bg-white px-3 py-1.5 text-[14.5px] text-[#1f3350] focus:border-[#c9a54c] focus:outline-none"
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[14px]">
          <span className="mr-1 text-[#64748b]">地區</span>
          {['北部', '中部', '南部', '東部'].map((v) => <Toggle key={v} v={v} cur={region} set={setRegion} />)}
          <span className="ml-3 mr-1 text-[#64748b]">公私立</span>
          {['公立', '私立'].map((v) => <Toggle key={v} v={v} cur={own} set={setOwn} />)}
          <span className="ml-3 mr-1 text-[#64748b]">類別</span>
          {['一般大學', '技專校院'].map((v) => <Toggle key={v} v={v} cur={kind} set={setKind} />)}
        </div>
        {filtering && (
          <div className="mt-2 border-t border-[#ece8df] pt-2">
            {candidates.length === 0 ? (
              <p className="text-[14px] text-[#94a3b8]">沒有符合的學校</p>
            ) : (
              <>
                <div className="mb-1.5 flex items-center gap-3 text-[13.5px] text-[#64748b]">
                  <span>點校名加入（符合 {candidates.length} 校）</span>
                  {candidates.length > 1 && (
                    <button type="button" className="text-[#2f80ed] hover:underline"
                      onClick={() => setPicked((p) => [...p, ...candidates.map((s) => s.code).filter((c) => !p.includes(c))].slice(0, MAX_PICK))}>
                      全部加入{candidates.length > MAX_PICK - others.length ? `（前 ${Math.max(0, MAX_PICK - others.length)} 校）` : ''}
                    </button>
                  )}
                </div>
                <div className="flex max-h-[132px] flex-wrap gap-1.5 overflow-y-auto">
                  {candidates.map((s) => {
                    const sel = picked.includes(s.code);
                    return (
                      <button key={s.code} type="button" onClick={() => (sel ? remove(s.code) : add(s.code))}
                        className={`${chip} ${sel ? 'border-[#2f80ed] bg-[#eaf2fe] text-[#1f3350]' : off}`}>
                        {sel ? '✓ ' : '+ '}
                        {short(s.name)}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* 結果 */}
      <div className="mt-5">
        {needDept ? (
          <p className="rounded-xl bg-[#faf9f6] px-4 py-6 text-center text-[15px] text-[#64748b]">
            這是以「系所」統計的指標，請先在上方「系所」輸入系名（例：環工），再比較各校同類系。
          </p>
        ) : others.length === 0 ? (
          <p className="rounded-xl bg-[#faf9f6] px-4 py-6 text-center text-[15px] text-[#64748b]">
            加入 1 所以上學校，就會畫出和{short(focusSchoolName)}的逐年比較。
          </p>
        ) : loading ? (
          <div className="flex h-[220px] items-center justify-center text-[15px] text-[#64748b]">計算中…</div>
        ) : series.length === 0 || years.length === 0 ? (
          <p className="rounded-xl bg-[#faf9f6] px-4 py-6 text-center text-[15px] text-[#64748b]">所選學校在這個指標沒有資料。</p>
        ) : (
          <>
            <h3 className="text-[19px] font-bold leading-snug text-[#1f3350]">{insight.title}</h3>
            <p className="mt-1 text-[14px] text-[#64748b]">
              {metric?.name}｜{yr(years[0])}～{yr(years[years.length - 1])} 學年度
              {scopeNote ? `｜${scopeNote}` : ''}
              {metric?.unit ? `｜單位：${metric.unit}` : ''}
              {!useLines ? `｜超過 ${LINE_MAX} 條線改用熱力圖，顏色越深數值越高` : ''}
            </p>
            <div className="mt-3">
              {useLines ? <LineChart series={series} years={years} fmt={fmt} yr={yr} /> : <HeatMap series={series} years={years} fmt={fmt} yr={yr} />}
            </div>
            {insight.points.length > 0 && (
              <ul className="mt-4 space-y-1.5 rounded-xl bg-[#faf9f6] px-4 py-3 text-[15px] text-[#334155]">
                {insight.points.map((p) => (
                  <li key={p} className="flex gap-2">
                    <span className="text-[#c9a54c]">●</span>
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-[13px] text-[#94a3b8]">
              學校由使用者自選，非官方分組。{department ? `系名以「${department}」比對，同校若有多個相符系所會分開列。` : ''}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function buildInsight(
  series: Series[],
  years: string[],
  metric: CatalogColumn | null,
  fmt: (v: number | null) => string,
  yr: (y: string) => string,
): { title: string; points: string[] } {
  const f = series.find((s) => s.isFocus);
  const mName = metric?.name.replace(/\(.*?\)|（.*?）/g, '') || '';
  const isRate = metric ? isRateColumn(metric) : false;
  const diffText = (d: number) => {
    const n = Math.abs(d).toLocaleString('zh-TW', { maximumFractionDigits: isRate ? 2 : 0 });
    return `${d >= 0 ? '+' : '−'}${n}${isRate && (metric?.unit || '').includes('%') ? ' 個百分點' : ''}`;
  };
  const pts = (s: Series) => s.values.map((v, i) => ({ v, y: yr(years[i]) })).filter((p): p is { v: number; y: string } => p.v != null);
  const points: string[] = [];
  let title = `${mName}：所選 ${series.length} 校逐年比較`;

  if (f) {
    const p = pts(f);
    if (p.length >= 2) {
      const first = p[0];
      const last = p[p.length - 1];
      const minI = p.reduce((m, x, i) => (x.v < p[m].v ? i : m), 0);
      const maxI = p.reduce((m, x, i) => (x.v > p[m].v ? i : m), 0);
      const span = Math.max(...p.map((x) => x.v)) - Math.min(...p.map((x) => x.v)) || 1;
      const nm = f.label;
      if (minI > 0 && minI < p.length - 1 && last.v - p[minI].v > span * 0.3)
        title = `${nm}${mName}自 ${p[minI].y} 年低點 ${fmt(p[minI].v)} 回升至 ${last.y} 年 ${fmt(last.v)}`;
      else if (maxI > 0 && maxI < p.length - 1 && p[maxI].v - last.v > span * 0.3)
        title = `${nm}${mName}自 ${p[maxI].y} 年高點 ${fmt(p[maxI].v)} 降至 ${last.y} 年 ${fmt(last.v)}`;
      else
        title = `${nm}${mName}${last.v >= first.v ? '上升' : '下降'}：${first.y} 年 ${fmt(first.v)} → ${last.y} 年 ${fmt(last.v)}`;
      points.push(`${nm} ${first.y}→${last.y} 年：${fmt(first.v)} → ${fmt(last.v)}（${diffText(last.v - first.v)}）`);
    }
  }

  // 最新年度在所選學校中的位置
  const li = years.length - 1;
  const latest = series.filter((s) => s.values[li] != null).sort((a, b) => b.values[li]! - a.values[li]!);
  if (latest.length >= 2) {
    const y = yr(years[li]);
    const fi = latest.findIndex((s) => s.isFocus);
    const rank = fi >= 0 ? 1 + latest.filter((s) => s.values[li]! > latest[fi].values[li]!).length : 0;
    points.push(
      (fi >= 0 ? `${y} 年在所選 ${latest.length} 校中排第 ${rank}（由高到低）；` : `${y} 年`) +
        `最高 ${latest[0].label} ${fmt(latest[0].values[li])}，最低 ${latest[latest.length - 1].label} ${fmt(latest[latest.length - 1].values[li])}`,
    );
  }
  // 變化最大的學校
  const changes = series
    .map((s) => {
      const p = pts(s);
      return p.length >= 2 && s.values[s.values.length - 1] != null ? { s, d: p[p.length - 1].v - p[0].v } : null;
    })
    .filter((x): x is { s: Series; d: number } => !!x);
  if (changes.length >= 3) {
    const up = changes.reduce((a, b) => (b.d > a.d ? b : a));
    const dn = changes.reduce((a, b) => (b.d < a.d ? b : a));
    if (up.d > 0) points.push(`增加最多：${up.s.label}（${diffText(up.d)}）`);
    if (dn.d < 0) points.push(`減少最多：${dn.s.label}（${diffText(dn.d)}）`);
  }
  return { title, points };
}

function niceRange(lo: number, hi: number) {
  const span = hi - lo || Math.abs(hi) || 1;
  const step0 = span / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || 10 * mag;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(Number(t.toFixed(6)));
  return { min, max, ticks };
}

const tickFmt = (t: number) => (Math.abs(t) >= 10000 ? `${(t / 10000).toLocaleString('zh-TW', { maximumFractionDigits: 1 })}萬` : t.toLocaleString('zh-TW'));

function LineChart({ series, years, fmt, yr }: { series: Series[]; years: string[]; fmt: (v: number | null) => string; yr: (y: string) => string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const H = 340;
  const labelW = Math.min(240, Math.max(90, ...series.map((s) => s.label.length * 13 + 70)));
  const pad = { l: 56, r: labelW, t: 16, b: 34 };
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  let lo = Math.min(...all);
  const hi = Math.max(...all);
  // 數值都擠在高處時（例如註冊率 80～100）從適當位置起算，並註明
  const fromZero = lo <= 0 || lo <= hi * 0.3;
  if (fromZero) lo = 0;
  const { min, max, ticks } = niceRange(lo, hi);
  const iw = width - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (years.length === 1 ? iw / 2 : (i * iw) / (years.length - 1));
  const y = (v: number) => pad.t + ih - ((v - min) / (max - min || 1)) * ih;

  // 線尾標籤：依數值排開，避免重疊
  const ends = series
    .map((s) => {
      let i = s.values.length - 1;
      while (i >= 0 && s.values[i] == null) i--;
      return i >= 0 ? { s, i, v: s.values[i]!, ly: y(s.values[i]!) } : null;
    })
    .filter((e): e is { s: Series; i: number; v: number; ly: number } => !!e)
    .sort((a, b) => a.ly - b.ly);
  for (let k = 1; k < ends.length; k++) if (ends[k].ly - ends[k - 1].ly < 34) ends[k].ly = ends[k - 1].ly + 34;

  return (
    <div ref={ref} className="relative w-full" onMouseLeave={() => setHover(null)}>
      <svg width={width} height={Math.max(H, (ends[ends.length - 1]?.ly ?? 0) + 22)} className="block">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={pad.l + iw} y1={y(t)} y2={y(t)} stroke="#ece8df" />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize={13} fill="#94a3b8">{tickFmt(t)}</text>
          </g>
        ))}
        {years.map((yy, i) => (
          <text key={yy} x={x(i)} y={H - 10} textAnchor="middle" fontSize={14} fill="#64748b">{yr(yy)}</text>
        ))}
        {!fromZero && (
          <text x={pad.l} y={H - pad.b - 6} fontSize={12} fill="#94a3b8">（縱軸自 {tickFmt(min)} 起）</text>
        )}
        {hover && <line x1={x(hover.i)} x2={x(hover.i)} y1={pad.t} y2={pad.t + ih} stroke="#cbd5e1" strokeDasharray="3 3" />}
        {[...series].sort((a, b) => Number(a.isFocus) - Number(b.isFocus)).map((s) => {
          const segs: string[] = [];
          let d = '';
          s.values.forEach((v, i) => {
            if (v == null) {
              if (d) segs.push(d);
              d = '';
            } else d += `${d ? 'L' : 'M'}${x(i)},${y(v)}`;
          });
          if (d) segs.push(d);
          return (
            <g key={s.key}>
              {segs.map((p) => (
                <path key={p} d={p} fill="none" stroke={s.color} strokeWidth={s.isFocus ? 3.5 : 2.2} strokeLinejoin="round" />
              ))}
              {s.values.map((v, i) =>
                v == null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={s.isFocus ? 4.5 : 3.5} fill="#fff" stroke={s.color} strokeWidth={2} />,
              )}
            </g>
          );
        })}
        {ends.map((e) => (
          <g key={e.s.key}>
            {Math.abs(e.ly - y(e.v)) > 2 && (
              <line x1={x(e.i) + 6} y1={y(e.v)} x2={pad.l + iw + 8} y2={e.ly} stroke={e.s.color} strokeOpacity={0.5} />
            )}
            <text x={pad.l + iw + 12} y={e.ly - 2} fontSize={15} fontWeight={700} fill={e.s.color}>{fmt(e.v)}</text>
            <text x={pad.l + iw + 12} y={e.ly + 14} fontSize={13} fill={e.s.color}>
              {e.s.isFocus ? '★ ' : ''}{e.s.label.length > 16 ? e.s.label.slice(0, 15) + '…' : e.s.label}
            </text>
          </g>
        ))}
        <rect
          x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent"
          onMouseMove={(ev) => {
            const r = (ev.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
            const px = ev.clientX - r.left;
            const i = Math.max(0, Math.min(years.length - 1, Math.round(((px - pad.l) / (iw || 1)) * (years.length - 1))));
            setHover({ i, x: ev.clientX, y: ev.clientY });
          }}
        />
      </svg>
      {hover && (
        <div className="pointer-events-none fixed z-50 rounded-lg border border-[#e5e1d8] bg-white px-3 py-2 text-[14px] shadow-lg"
          style={{ left: hover.x + 14, top: hover.y + 12 }}>
          <div className="mb-1 font-bold text-[#1f3350]">{yr(years[hover.i])} 學年度</div>
          {[...series].sort((a, b) => (b.values[hover.i] ?? -Infinity) - (a.values[hover.i] ?? -Infinity)).map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5" style={{ color: s.color }}>
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="tabular-nums font-medium text-[#1f3350]">{fmt(s.values[hover.i])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HeatMap({ series, years, fmt, yr }: { series: Series[]; years: string[]; fmt: (v: number | null) => string; yr: (y: string) => string }) {
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  // 單一藍色系：淺 → 深
  const color = (v: number) => {
    const t = hi === lo ? 0.6 : (v - lo) / (hi - lo);
    const a = [234, 242, 252];
    const b = [23, 63, 125];
    const c = a.map((ai, k) => Math.round(ai + (b[k] - ai) * (0.08 + t * 0.92)));
    return { bg: `rgb(${c.join(',')})`, fg: t > 0.45 ? '#fff' : '#1f3350' };
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate" style={{ borderSpacing: 3 }}>
        <thead>
          <tr>
            <th className="w-[1%]" />
            {years.map((y) => (
              <th key={y} className="px-2 pb-1 text-center text-[14px] font-medium text-[#64748b]">{yr(y)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.key}>
              <th className={`w-[1%] whitespace-nowrap pr-3 text-left text-[14.5px] ${s.isFocus ? 'font-bold text-[#e07a2e]' : 'font-normal text-[#334155]'}`}>
                {s.isFocus ? '★ ' : ''}{s.label}
              </th>
              {s.values.map((v, i) => {
                const c = v == null ? null : color(v);
                return (
                  <td key={i} className="min-w-[78px] rounded-md px-2 py-2 text-center text-[14.5px] font-medium tabular-nums"
                    style={c ? { background: c.bg, color: c.fg } : { background: '#f4f2ee', color: '#94a3b8' }}
                    title={`${s.label}｜${yr(years[i])} 年｜${fmt(v)}`}>
                    {v == null ? '—' : fmt(v).replace(/%$/, '')}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2 text-[13px] text-[#64748b]">
        <span className="tabular-nums">{fmt(lo)}</span>
        <span className="h-2.5 w-40 rounded-full" style={{ background: `linear-gradient(90deg, ${color(lo).bg}, ${color(hi).bg})` }} />
        <span className="tabular-nums">{fmt(hi)}</span>
      </div>
    </div>
  );
}
