import { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { CatalogTable, ExtraFilter, SchoolInfo, TrendPoint } from '../types';
import { duckdbEngine } from '../services/duckdbService';
import { TUNGHAI_CODE, filterSchoolsByPeerGroup, formatMetricValue } from '../utils/catalogUtils';

type Dir = 'high' | 'low' | 'none';
interface Kpi {
  id: string;
  tableId: string;
  col: string; // 欄位名稱（開頭比對）
  label: string;
  ask: string; // 白話說明
  unit?: string;
  dir: Dir;
  extra?: ExtraFilter[];
  wan?: boolean;
  more?: boolean; // 放在「更多指標」
}

const KPIS: Kpi[] = [
  { id: 'student', tableId: 'stat_university_student', col: '在學學生數小計', label: '在學學生數', ask: '全校各學制在學人數', unit: '人', dir: 'none' },
  { id: 'reg', tableId: 'stat_university_registration_rate', col: '全校新生註冊率', label: '新生註冊率', ask: '錄取的新生有多少人來報到', unit: '%', dir: 'high' },
  { id: 'stable', tableId: 'studb_university_student_school_attendance_rate', col: '前一學年度學生就學穩定率', label: '學士班就學穩定率', ask: '上學年的學生，這學年還在學的比例', unit: '%', dir: 'high', extra: [{ col: '學制班別', value: '學士班(日間)' }] },
  { id: 'ratio', tableId: 'stat_university_teacher_student_ratio', col: '日間生師比', label: '日間生師比', ask: '平均每位老師帶幾位學生（越低越好）', dir: 'low' },
  { id: 'fund', tableId: 'sird_industry_cooperative_research_project_ratio', col: '專任教師每師平均承接計畫總經費', label: '每位老師承接計畫經費', ask: '老師平均爭取到的計畫經費', dir: 'high', wan: true },
  { id: 'foreign', tableId: 'stat_foreign_student_group_by_identity', col: '境外學位生總人數(A)(A=B+C+D+E)小計', label: '境外學位生數', ask: '正在修讀學位的境外學生人數', unit: '人', dir: 'none' },
  { id: 'tuition', tableId: 'accounting_private_tuitions_fees_income', col: '學雜費收入占總收入之比率', label: '學雜費占總收入', ask: '學校收入有多少靠學費（僅私立學校有資料）', unit: '%', dir: 'none', more: true },
  { id: 'teacher', tableId: 'stat_university_regular_teacher', col: '專任教師數-教師總數總計', label: '專任教師數', ask: '全校專任老師人數', unit: '人', dir: 'none', more: true },
];

interface Card {
  kpi: Kpi;
  year: string;
  value: number;
  prev: number | null;
  prevYear: string | null;
  rank: number;
  total: number;
  median: number | null;
  series: TrendPoint[];
  tone: 'good' | 'weak' | 'mid' | 'none';
  colName: string;
  fmt: (v: number) => string;
}
type State = { status: 'loading' } | { status: 'empty' } | { status: 'ok'; card: Card };

const num = (y: string | number) => Number(String(y).replace(/[^\d]/g, '')) || 0;

export function Overview({
  ready, tables, schools, onOpen,
}: {
  ready: boolean;
  tables: CatalogTable[];
  schools: SchoolInfo[];
  onOpen: (tableId: string, colName: string, own: 'private' | 'any') => void;
}) {
  const [showMore, setShowMore] = useState(false);
  const [own, setOwn] = useState<'private' | 'any'>('private');
  const [data, setData] = useState<Record<string, State>>({});
  const peers = useMemo(() => filterSchoolsByPeerGroup(schools, own === 'private' ? 'private_general' : 'general'), [schools, own]);
  const peerName = own === 'private' ? '私立一般大學' : '一般大學';

  useEffect(() => {
    if (!ready || peers.length === 0) return;
    let dead = false;
    setData({});
    KPIS.forEach(async (kpi) => {
      let st: State = { status: 'empty' };
      try {
        const table = tables.find((t) => t.id === kpi.tableId);
        const col = table?.columns.find((c) => c.name.startsWith(kpi.col));
        if (table && col) {
          const years = (await duckdbEngine.getTableYears(table)).map(String).sort((a, b) => num(b) - num(a));
          const [rowsByYear, series] = await Promise.all([
            (async () => {
              for (const y of years.slice(0, 3)) {
                const rows = await duckdbEngine.querySchoolComparison({ table, year: y, metricCol: col, peerSchools: peers, focusSchoolCode: TUNGHAI_CODE, extra: kpi.extra });
                if (rows.some((r) => r.isTunghai)) return { y, rows };
              }
              return null;
            })(),
            duckdbEngine.queryTrendSeries({ table, metricCol: col, peerSchools: peers, focusSchoolCode: TUNGHAI_CODE, extra: kpi.extra }),
          ]);
          if (rowsByYear) {
            const { y, rows } = rowsByYear;
            const me = rows.find((r) => r.isTunghai)!;
            const sorted = [...rows].sort((a, b) => (kpi.dir === 'low' ? a.value - b.value : b.value - a.value));
            const rank = sorted.findIndex((r) => r.isTunghai) + 1;
            const pts = series.filter((p) => p.focusValue !== null);
            const before = pts.filter((p) => num(p.year) < num(y)).pop() || null;
            const third = rows.length / 3;
            const tone: Card['tone'] = kpi.dir === 'none' ? 'none' : rank <= third ? 'good' : rank > rows.length - third ? 'weak' : 'mid';
            const med = series.find((p) => num(p.year) === num(y))?.peerMedian ?? null;
            st = {
              status: 'ok',
              card: {
                kpi, year: y, value: me.value, prev: before?.focusValue ?? null, prevYear: before?.year ?? null,
                rank, total: rows.length, median: med, series: series.filter((p) => p.focusValue !== null || p.peerMedian !== null).slice(-9),
                tone, colName: col.name, fmt: (v) => kpi.wan ? `${(v / 10000).toLocaleString('zh-TW', { maximumFractionDigits: 1 })} 萬元` : formatMetricValue(v, { ...col, unit: kpi.unit === '%' ? '%' : '' }),
              },
            };
          }
        }
      } catch {
        st = { status: 'empty' };
      }
      if (!dead) setData((d) => ({ ...d, [kpi.id]: st }));
    });
    return () => { dead = true; };
  }, [ready, tables, peers]);

  const cards = KPIS.map((k) => data[k.id]).filter((s): s is { status: 'ok'; card: Card } => s?.status === 'ok').map((s) => s.card);
  const dirCards = cards.filter((c) => c.kpi.dir !== 'none');
  const good = dirCards.filter((c) => c.tone === 'good');
  const weak = dirCards.filter((c) => c.tone === 'weak');
  const loaded = Object.keys(data).length === KPIS.length;

  const seg = (k: 'private' | 'any', label: string) => (
    <button key={k} type="button" onClick={() => setOwn(k)}
      className={`flex-1 rounded-md px-3 py-1.5 text-[15px] ${own === k ? 'bg-white font-semibold text-[#1f3350]' : 'text-white/80 hover:bg-white/10'}`}>{label}</button>
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
      <aside className="sidebar-scroll flex w-full shrink-0 flex-col gap-5 overflow-y-auto bg-[#1f3350] p-4 text-white lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-[276px]">
        <div>
          <div className="mb-2 text-[15px] font-semibold text-white/90">和誰比？</div>
          <div className="flex gap-1 rounded-lg bg-white/10 p-1">{seg('private', '私立')}{seg('any', '公＋私')}</div>
          <p className="mt-2 text-[13.5px] leading-snug text-white/65">
            {own === 'private' ? '只和私立一般大學比（東海同屬此類）。' : '和公立、私立一般大學一起比。'}共 {peers.length} 所，實際比較的學校數以各卡片為準（有些學校當年沒資料）。
          </p>
        </div>
        <div className="hidden text-[13.5px] leading-relaxed text-white/65 lg:block">
          資料來源為教育部「大專校院校務資訊公開平台」。各指標取該指標最新有資料的學年度，所以年度可能不同，卡片上都有標示。
          <div className="mt-2">想看某個指標的完整比較，點卡片即可。</div>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-7">
        <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]"><span>首頁</span><ChevronRight className="h-3.5 w-3.5" /><span className="text-[#1f3350]">總覽</span></div>
        <h1 className="mt-1.5 font-serif-tc text-2xl font-bold leading-tight text-[#1f3350] sm:text-[30px]">東海大學　校務重點總覽</h1>
        <p className="mt-1.5 text-[15.5px] text-[#64748b]">東海和同類學校比，目前在哪個位置。點任一張卡片，看完整排名與各校比較。</p>

        <div className="mt-4 rounded-2xl border border-[#e5e1d8] bg-white p-5 shadow-[0_2px_12px_rgba(31,51,80,0.04)] sm:p-6">
          {!loaded && dirCards.length === 0 ? (
            <p className="text-[17px] text-[#64748b]">資料載入中…（第一次開啟約需數秒）</p>
          ) : (
            <>
              <p className="font-serif-tc text-[22px] font-bold leading-snug text-[#1f3350] sm:text-[26px]">
                在{peerName}（有資料的 {Math.max(...dirCards.map((c) => c.total))} 所）中，東海有 <span className="text-[#2e7d5b]">{good.length}</span> 項重點指標排前三分之一，
                <span className={weak.length > 0 ? 'text-[#d2493f]' : 'text-[#2e7d5b]'}>{weak.length}</span> 項排後三分之一。
              </p>
              <p className="mt-2 text-[14.5px] text-[#64748b]">
                統計的是有「好壞方向」的 {dirCards.length} 項：新生註冊率、就學穩定率、生師比、每位老師承接計畫經費。人數、規模類指標只呈現排名，不判斷好壞。
              </p>
            </>
          )}
        </div>

        {(() => {
          const render = (list: Kpi[]) => list.map((k) => {
            const st = data[k.id];
            if (!st) return <div key={k.id} className="h-[236px] animate-pulse rounded-2xl border border-[#e5e1d8] bg-white/70" />;
            if (st.status !== 'ok') {
              return (
                <div key={k.id} className="rounded-2xl border border-dashed border-[#d9d4c7] bg-white/60 p-5">
                  <div className="text-[17px] font-bold text-[#1f3350]">{k.label}</div>
                  <p className="mt-3 text-[15px] text-[#94a3b8]">這個比較範圍沒有東海的資料。</p>
                </div>
              );
            }
            return <KpiCard key={k.id} c={st.card} peerName={peerName} onOpen={() => onOpen(st.card.kpi.tableId, st.card.colName, own)} />;
          });
          const main = KPIS.filter((k) => !k.more), more = KPIS.filter((k) => k.more);
          return (
            <>
              <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{render(main)}</div>
              {more.length > 0 && (
                <div className="mt-5">
                  <button type="button" onClick={() => setShowMore((v) => !v)}
                    className="rounded-lg border border-[#d9d4c7] bg-white px-4 py-2 text-[15.5px] font-semibold text-[#1f3350] hover:border-[#c9a54c]">
                    {showMore ? '收起' : `更多指標（${more.length}）`}
                  </button>
                  {showMore && <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{render(more)}</div>}
                </div>
              )}
            </>
          );
        })()}
      </main>
    </div>
  );
}

const TONE = {
  good: { bar: '#2e7d5b', bg: '#e8f4ee', text: '#1f6b4a', label: '前段' },
  weak: { bar: '#d2493f', bg: '#fcebe9', text: '#b23a31', label: '後段' },
  mid: { bar: '#94a3b8', bg: '#eef1f5', text: '#475569', label: '中段' },
  none: { bar: '#94a3b8', bg: '#eef1f5', text: '#475569', label: '' },
} as const;

function KpiCard({ c, peerName, onOpen }: { c: Card; peerName: string; onOpen: () => void }) {
  const t = TONE[c.tone];
  const change = c.prev !== null && c.prev !== 0 ? ((c.value - c.prev) / Math.abs(c.prev)) * 100 : null;
  const isRate = c.kpi.unit === '%';
  const diffTxt = c.prev === null ? null : isRate ? `${c.value - c.prev >= 0 ? '+' : ''}${(c.value - c.prev).toFixed(2)} 個百分點` : `${change! >= 0 ? '+' : ''}${change!.toFixed(1)}%`;
  const rankWord = c.kpi.dir === 'none' ? `第 ${c.rank} 大` : `第 ${c.rank} 名`;
  return (
    <button type="button" onClick={onOpen}
      className="group flex flex-col rounded-2xl border border-[#e5e1d8] bg-white p-5 text-left shadow-[0_2px_12px_rgba(31,51,80,0.04)] transition-shadow hover:border-[#c9a54c] hover:shadow-[0_4px_18px_rgba(31,51,80,0.10)]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[17px] font-bold text-[#1f3350]">{c.kpi.label}</div>
          <div className="text-[13.5px] leading-snug text-[#94a3b8]">{c.kpi.ask}</div>
        </div>
        {t.label && <span className="shrink-0 rounded-full px-2.5 py-0.5 text-[13.5px] font-semibold" style={{ background: t.bg, color: t.text }}>{t.label}</span>}
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="font-serif-tc text-[38px] font-bold leading-none text-[#1f3350] tabular-nums">{c.fmt(c.value)}</span>
        {c.kpi.unit && c.kpi.unit !== '%' && <span className="text-[16px] text-[#64748b]">{c.kpi.unit}</span>}
      </div>
      <div className="mt-1.5 text-[15.5px] text-[#334155]">{peerName}<span className="font-bold text-[#1f3350]"> {rankWord}</span><span className="text-[#94a3b8]">／{c.total} 校</span></div>
      <Spark c={c} color={t.bar} />
      <div className="mt-1 flex items-center justify-between text-[13.5px] text-[#64748b]">
        <span>{c.year} 學年度{diffTxt ? `　較 ${c.prevYear} ${diffTxt}` : ''}</span>
        <span className="text-[#c9a54c] opacity-0 transition-opacity group-hover:opacity-100">看完整比較 ›</span>
      </div>
      {c.median !== null && <div className="mt-0.5 text-[13.5px] text-[#94a3b8]">同類中位數 {c.fmt(c.median)}{c.kpi.unit && c.kpi.unit !== '%' ? ` ${c.kpi.unit}` : ''}</div>}
    </button>
  );
}

function Spark({ c, color }: { c: Card; color: string }) {
  const W = 300, H = 64, p = 6;
  const pts = c.series;
  const fv = pts.map((q) => q.focusValue).filter((v): v is number => v !== null);
  if (pts.length < 2 || fv.length < 2) return <div className="h-[64px]" />;
  const f0 = Math.min(...fv), f1 = Math.max(...fv), fs = f1 - f0 || Math.abs(f1) * 0.02 || 1;
  // 同類中位數與東海差太遠時不畫（避免把東海壓成平線），文字仍會標示
  const mv = pts.map((q) => q.peerMedian).filter((v): v is number => v !== null);
  const showMed = mv.length > 1 && Math.min(...mv) >= f0 - fs && Math.max(...mv) <= f1 + fs;
  const vals = showMed ? [...fv, ...mv] : fv;
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const x = (i: number) => p + (i / (pts.length - 1)) * (W - 2 * p);
  const y = (v: number) => H - p - ((v - lo) / span) * (H - 2 * p);
  const path = (get: (q: TrendPoint) => number | null) => {
    let d = '', pen = false;
    pts.forEach((q, i) => { const v = get(q); if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    return d;
  };
  const last = pts.length - 1;
  const lv = pts[last].focusValue;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 h-auto w-full" aria-label="近年走勢">
      {showMed && <path d={path((q) => q.peerMedian)} fill="none" stroke="#b8c2d0" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
      <path d={path((q) => q.focusValue)} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      {lv !== null && <circle cx={x(last)} cy={y(lv)} r={4} fill={color} />}
    </svg>
  );
}
