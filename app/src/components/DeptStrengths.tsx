import { ChevronRight } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import type { CatalogTable, SchoolInfo } from '../types';
import { duckdbEngine } from '../services/duckdbService';

/**
 * 學系優勢分析：選本校一個系，和「教育部學科標準分類同一學類」的系所比較。
 * 同類 = 系所代碼前 4 碼相同（例：0712 環境保護技術）、同學校類別（一般大學／技專）、同學制。
 */

interface Props {
  ready: boolean;
  tables: CatalogTable[];
  schools: SchoolInfo[];
  focusSchoolCode: string;
  focusSchoolName: string;
}

type Level = '學士班(日間)' | '碩士班(日間)' | '博士班';
const LEVELS: Level[] = ['學士班(日間)', '碩士班(日間)', '博士班'];
const REG_LEVEL: Record<Level, string> = { '學士班(日間)': '學士班(含四技)', '碩士班(日間)': '碩士班', 博士班: '博士班' };

interface Indicator {
  id: string;
  name: string;
  unit: string;
  /** 越高越好、越低越好，或只描述不評好壞 */
  better: 'high' | 'low';
  tableId: string;
  /** 給「在學人數太少，僅供參考」判斷用的分母說明 */
  desc: string;
  sql: (lv: Level) => string;
}

const BASE = `substr(CAST("系所代碼" AS VARCHAR),1,4)`;
// 同一學校、同一系所代碼底下常有專班、國際學士班等不同名稱的列，合併成一列（比率以人數加權），避免同一個系被算兩次
const mk = (body: string) => `SELECT code, arg_max(school, n) AS school, dcode, arg_max(dname, n) AS dname, arg_max(stype, n) AS stype, MAX(y) AS y,
  CASE WHEN SUM(n) > 0 THEN SUM(v * n) / SUM(n) ELSE AVG(v) END AS v, SUM(n) AS n
  FROM (SELECT TRIM(CAST("學校統計處代碼" AS VARCHAR)) AS code, TRIM("學校名稱") AS school, TRIM(CAST("系所代碼" AS VARCHAR)) AS dcode,
    TRIM("系所名稱") AS dname, "學校類別" AS stype, y, v, COALESCE(n, 0) AS n FROM (${body}) t WHERE v IS NOT NULL) GROUP BY code, dcode`;

const INDICATORS: Indicator[] = [
  {
    id: 'reg', name: '新生註冊率', unit: '%', better: 'high', tableId: 'stat_department_registration_rate', desc: '核定招生名額',
    sql: (lv) => mk(`SELECT *, CAST("學年度" AS INTEGER) AS y, "新生註冊率(%)" AS v, "總量內核定新生招生名額" AS n FROM stat_department_registration_rate
      WHERE "日間/進修" = '${lv === '博士班' ? '日間' : '日間'}' AND "學制班別" = '${REG_LEVEL[lv]}'
      AND CAST("學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_department_registration_rate)`),
  },
  {
    id: 'suspend', name: '休學率', unit: '%', better: 'low', tableId: 'stat_suspend_student_new', desc: '在學學生數',
    sql: (lv) => mk(`SELECT "學校統計處代碼", arg_max("學校名稱", "在學學生數") AS "學校名稱", "系所代碼", arg_max("系所名稱", "在學學生數") AS "系所名稱",
        arg_max("學校類別", "在學學生數") AS "學校類別", CAST(MAX("學年度") AS INTEGER) AS y,
        SUM("於學年底處於休學狀態之人數-總計") * 100.0 / NULLIF(SUM("在學學生數"), 0) AS v, SUM("在學學生數") AS n
      FROM stat_suspend_student_new WHERE "學制班別" = '${lv}'
      AND CAST("學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_suspend_student_new)
      GROUP BY "學校統計處代碼", "系所代碼"
      -- 有些系的專班（例：五年制）只有休學／退學人數、在學人數卻是 0，分母對不上，這種系不列入
      HAVING SUM(CASE WHEN "在學學生數" = 0 AND "於學年底處於休學狀態之人數-總計" > 0 THEN 1 ELSE 0 END) = 0`),
  },
  {
    id: 'dropout', name: '退學率（每學期）', unit: '%', better: 'low', tableId: 'stat_drop_out_student_new', desc: '在學學生數',
    sql: (lv) => mk(`SELECT "學校統計處代碼", arg_max("學校名稱", "在學學生數") AS "學校名稱", "系所代碼", arg_max("系所名稱", "在學學生數") AS "系所名稱",
        arg_max("學校類別", "在學學生數") AS "學校類別", CAST(MAX("學年度") AS INTEGER) AS y,
        SUM("學期間退學人數-總計") * 100.0 / NULLIF(SUM("在學學生數"), 0) AS v, SUM("在學學生數") / COUNT(DISTINCT "學期") AS n
      FROM stat_drop_out_student_new WHERE "學制班別" = '${lv}'
      AND CAST("學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_drop_out_student_new)
      GROUP BY "學校統計處代碼", "系所代碼"
      -- 有些系的專班（例：五年制）只有休學／退學人數、在學人數卻是 0，分母對不上，這種系不列入
      HAVING SUM(CASE WHEN "在學學生數" = 0 AND "學期間退學人數-總計" > 0 THEN 1 ELSE 0 END) = 0`),
  },
  {
    id: 'foreign', name: '外國學生比率', unit: '%', better: 'high', tableId: 'stat_foreign_student', desc: '在學學生數',
    sql: (lv) => mk(`SELECT s."學校統計處代碼" AS "學校統計處代碼", arg_max(s."學校名稱", s."在學學生數小計") AS "學校名稱", s."系所代碼" AS "系所代碼",
        arg_max(s."系所名稱", s."在學學生數小計") AS "系所名稱", arg_max(s."學校類別", s."在學學生數小計") AS "學校類別", CAST(MAX(s."學年度") AS INTEGER) AS y,
        COALESCE(MAX(f.c), 0) * 100.0 / NULLIF(SUM(s."在學學生數小計"), 0) AS v, SUM(s."在學學生數小計") AS n
      FROM stat_student s LEFT JOIN (SELECT "學年度", "學校統計處代碼", "系所代碼", "學制班別(日間)", SUM("外國學生小計") AS c FROM stat_foreign_student GROUP BY ALL) f
        ON f."學年度" = s."學年度" AND f."學校統計處代碼" = s."學校統計處代碼" AND f."系所代碼" = s."系所代碼" AND f."學制班別(日間)" = s."學制班別"
      WHERE s."學制班別" = '${lv}' AND CAST(s."學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_foreign_student)
      GROUP BY s."學校統計處代碼", s."系所代碼", s."學年度"`),
  },
  {
    id: 'outland', name: '境外學位生比率', unit: '%', better: 'high', tableId: 'stat_outland_student', desc: '在學學生數',
    sql: (lv) => mk(`SELECT s."學校統計處代碼" AS "學校統計處代碼", arg_max(s."學校名稱", s."在學學生數小計") AS "學校名稱", s."系所代碼" AS "系所代碼",
        arg_max(s."系所名稱", s."在學學生數小計") AS "系所名稱", arg_max(s."學校類別", s."在學學生數小計") AS "學校類別", CAST(MAX(s."學年度") AS INTEGER) AS y,
        COALESCE(MAX(f.c), 0) * 100.0 / NULLIF(SUM(s."在學學生數小計"), 0) AS v, SUM(s."在學學生數小計") AS n
      FROM stat_student s LEFT JOIN (SELECT "學年度", "學校統計處代碼", "系所代碼", "學制班別(日間)", SUM("境外學位生數小計") AS c FROM stat_outland_student GROUP BY ALL) f
        ON f."學年度" = s."學年度" AND f."學校統計處代碼" = s."學校統計處代碼" AND f."系所代碼" = s."系所代碼" AND f."學制班別(日間)" = s."學制班別"
      WHERE s."學制班別" = '${lv}' AND CAST(s."學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_outland_student)
      GROUP BY s."學校統計處代碼", s."系所代碼", s."學年度"`),
  },
];

interface Row { code: string; school: string; dcode: string; dname: string; stype: string; y: number; v: number; n: number | null }

const short = (n: string) => n.replace(/^.*學校財團法人/, '').replace(/^國立/, '');
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const f2 = (v: number) => v.toLocaleString('zh-TW', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const MIN_PEERS = 5; // 含本校至少要有幾個系才排名
const SMALL = 20; // 分母少於這個數的比率不穩定

export function DeptStrengths({ ready, tables, schools, focusSchoolCode, focusSchoolName }: Props) {
  const [level, setLevel] = useState<Level>('學士班(日間)');
  const [depts, setDepts] = useState<{ dcode: string; dname: string }[]>([]);
  const [dcode, setDcode] = useState('');
  const [data, setData] = useState<Record<string, Row[]> | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [prepared, setPrepared] = useState(false);

  const need = useMemo(() => {
    const ids = new Set([...INDICATORS.map((i) => i.tableId), 'stat_student']);
    return tables.filter((t) => ids.has(t.id));
  }, [tables]);

  useEffect(() => {
    if (!ready || need.length < 6) return;
    let off = false;
    setLoading(true);
    duckdbEngine
      .prepareForAI(need, schools)
      .then(() => !off && setPrepared(true))
      .catch((e) => !off && setError(String(e.message || e)))
      .finally(() => !off && setLoading(false));
    return () => {
      off = true;
    };
  }, [ready, need, schools]);

  // 本校在這個學制有哪些系
  useEffect(() => {
    if (!prepared) return;
    let off = false;
    duckdbEngine
      .runReadOnlyQuery(
        `SELECT DISTINCT TRIM(CAST("系所代碼" AS VARCHAR)) AS dcode, TRIM("系所名稱") AS dname FROM stat_student
         WHERE TRIM(CAST("學校統計處代碼" AS VARCHAR)) = '${focusSchoolCode}' AND "學制班別" = '${level}'
         AND CAST("學年度" AS INTEGER) = (SELECT MAX(CAST("學年度" AS INTEGER)) FROM stat_student) ORDER BY 2`,
      )
      .then((r) => {
        if (off) return;
        const list = r.rows.map((x) => ({ dcode: String(x.dcode), dname: String(x.dname) }));
        setDepts(list);
        setDcode((c) => (list.some((d) => d.dcode === c) ? c : list[0]?.dcode || ''));
      })
      .catch((e) => !off && setError(String(e.message || e)));
    return () => {
      off = true;
    };
  }, [prepared, level, focusSchoolCode]);

  // 同學類的所有系所數值
  useEffect(() => {
    if (!prepared || !dcode) return;
    let off = false;
    setLoading(true);
    setError('');
    setExcluded(new Set());
    const cls = dcode.slice(0, 4);
    Promise.all(
      INDICATORS.map((ind) =>
        duckdbEngine
          .runReadOnlyQuery(
            `SELECT * FROM (${ind.sql(level)}) WHERE substr(dcode,1,4) = '${cls}' AND stype = (SELECT stype FROM (${ind.sql(level)}) WHERE code = '${focusSchoolCode}' AND dcode = '${dcode}' LIMIT 1)`,
          )
          .then((r) => [ind.id, r.rows.map((x) => ({ ...x, v: Number(x.v), n: x.n == null ? null : Number(x.n), y: Number(x.y) })) as Row[]] as const),
      ),
    )
      .then((e) => !off && setData(Object.fromEntries(e)))
      .catch((e) => !off && setError(String(e.message || e)))
      .finally(() => !off && setLoading(false));
    return () => {
      off = true;
    };
  }, [prepared, dcode, level, focusSchoolCode]);

  const focusDept = depts.find((d) => d.dcode === dcode);
  const key = (r: Row) => `${r.code}|${r.dcode}`;

  // 同類系所清單（任一指標有資料就列出）
  const peers = useMemo(() => {
    const m = new Map<string, Row>();
    Object.values(data || {}).flat().forEach((r) => !m.has(key(r)) && m.set(key(r), r));
    return [...m.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [data]);

  const results = useMemo(() => {
    if (!data) return [];
    return INDICATORS.map((ind) => {
      const all = (data[ind.id] || []).filter((r) => !excluded.has(key(r)) || (r.code === focusSchoolCode && r.dcode === dcode));
      const me = all.find((r) => r.code === focusSchoolCode && r.dcode === dcode);
      if (!me) return { ind, me: null as Row | null, n: all.length, rank: 0, med: 0, best: 0, ratio: 0, small: false, ranked: false, all };
      const vals = all.map((r) => r.v);
      const better = vals.filter((x) => (ind.better === 'high' ? x > me.v + 1e-6 : x < me.v - 1e-6)).length;
      const rank = better + 1;
      const ranked = all.length >= MIN_PEERS;
      return {
        ind, me, n: all.length, rank, med: median(vals), ratio: all.length > 1 ? 1 - better / (all.length - 1) : 0.5,
        best: ind.better === 'high' ? Math.max(...vals) : Math.min(...vals),
        small: me.n != null && me.n < SMALL, ranked, all,
      };
    });
  }, [data, excluded, focusSchoolCode, dcode]);

  const strengths = results.filter((r) => r.me && r.ranked && r.ratio >= 0.67 && r.me.v !== r.med);
  const weak = results.filter((r) => r.me && r.ranked && r.ratio <= 0.33 && r.me.v !== r.med);
  const mid = results.filter((r) => r.me && !strengths.includes(r) && !weak.includes(r));
  const none = results.filter((r) => !r.me);

  const Card = ({ r, tone }: { r: (typeof results)[number]; tone: 'good' | 'bad' | 'mid' }) => {
    const me = r.me!;
    const color = tone === 'good' ? '#2a9d8f' : tone === 'bad' ? '#d1495b' : '#64748b';
    const vals = r.all.map((x) => x.v);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pos = (v: number) => (hi === lo ? 50 : ((v - lo) / (hi - lo)) * 100);
    return (
      <div className="rounded-xl border border-[#ece8df] bg-white p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-[16px] font-bold text-[#1f3350]">
            {r.ind.name}
            <span className="ml-2 text-[13px] font-normal text-[#94a3b8]">{me.y} 學年度・{r.ind.better === 'high' ? '越高越好' : '越低越好'}</span>
          </div>
          <div className="text-[20px] font-bold tabular-nums" style={{ color }}>{f2(me.v)}{r.ind.unit}</div>
        </div>
        <div className="mt-1 text-[14.5px] text-[#475569]">
          {r.ranked ? (
            <>
              同類 {r.n} 系中<b className="mx-1" style={{ color }}>第 {r.rank} 名</b>・同類中位數 {f2(r.med)}{r.ind.unit}・最佳 {f2(r.best)}{r.ind.unit}
            </>
          ) : (
            <>同類只有 {r.n} 個系所，不足 {MIN_PEERS} 個，不排名・同類中位數 {f2(r.med)}{r.ind.unit}</>
          )}
        </div>
        {r.small && <div className="mt-1 text-[13px] text-[#c2410c]">⚠ {r.ind.desc}只有 {me.n}，比率容易受一兩個人影響，僅供參考</div>}
        <div className="relative mt-3 h-6">
          <div className="absolute left-0 right-0 top-[11px] h-[2px] bg-[#ece8df]" />
          {r.all.map((x) => (
            <span key={key(x)} title={`${short(x.school)}｜${x.dname}｜${f2(x.v)}${r.ind.unit}`}
              className="absolute top-[6px] h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-[#b6c3d6]" style={{ left: `${pos(x.v)}%` }} />
          ))}
          <span className="absolute top-[11px] h-5 w-[2px] -translate-y-1/2 bg-[#64748b]" style={{ left: `${pos(r.med)}%` }} title="同類中位數" />
          <span className="absolute top-[3px] h-4 w-4 -translate-x-1/2 rounded-full border-2 border-white" style={{ left: `${pos(me.v)}%`, background: '#e07a2e' }} title={focusSchoolName} />
        </div>
        <div className="flex justify-between text-[12px] text-[#94a3b8]"><span>{f2(lo)}</span><span>灰點＝同類其他系，橘點＝本校，直線＝中位數</span><span>{f2(hi)}</span></div>
      </div>
    );
  };

  const toggle = (k: string) =>
    setExcluded((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col gap-4 bg-[#1f3350] p-4 text-white lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-[276px] lg:overflow-hidden">
        <div>
          <div className="mb-3 text-[15px] font-semibold text-white/90">比較條件</div>
          <label className="mb-1 block text-[14px] text-white/60">學制</label>
          <select value={level} onChange={(e) => setLevel(e.target.value as Level)} className="w-full rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-[15.5px] text-white focus:border-[#c9a54c] focus:outline-none [&>option]:text-[#1f2937]">
            {LEVELS.map((l) => <option key={l}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-[14px] text-white/60">{short(focusSchoolName)}的系所</label>
          <select value={dcode} onChange={(e) => setDcode(e.target.value)} className="w-full rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-[15.5px] text-white focus:border-[#c9a54c] focus:outline-none [&>option]:text-[#1f2937]">
            {depts.map((d) => <option key={d.dcode} value={d.dcode}>{d.dname}</option>)}
          </select>
        </div>
        {focusDept && (
          <p className="text-[13.5px] leading-relaxed text-white/70">
            同類定義：系所代碼前 4 碼同為 <b className="text-white">{dcode.slice(0, 4)}</b>（教育部學科標準分類的學類）、同學校類別、同學制
            {peers.length > 0 && <>，共 {new Set(peers.map((p) => p.code)).size} 校 {peers.length} 個系所</>}。
          </p>
        )}
        {peers.length > 0 && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-1.5 text-[14px] text-white/60">同類系所（不想比的取消勾選）</div>
            <div className="sidebar-scroll max-h-[280px] overflow-y-auto rounded-lg border border-white/10 bg-white/5 p-2 lg:max-h-none lg:flex-1">
              {peers.map((p) => {
                const mine = p.code === focusSchoolCode && p.dcode === dcode;
                return (
                  <label key={key(p)} className="flex cursor-pointer items-start gap-2 py-1 text-[14px] leading-snug text-white/85">
                    <input type="checkbox" disabled={mine} checked={mine || !excluded.has(key(p))} onChange={() => toggle(key(p))} className="mt-0.5 h-4 w-4 shrink-0 accent-[#c9a54c]" />
                    <span>
                      <span className="font-medium text-white">{short(p.school)}</span>
                      <span className="text-white/65"> {p.dname}</span>
                      {mine && <span className="ml-1 rounded bg-[#e07a2e] px-1.5 text-[12px] text-white">本校</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </aside>
      <div className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-7"><div className="mx-auto max-w-6xl space-y-5">
      <header className="space-y-3">
        <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]">
          <span>分析工具</span>
          <ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" />
          <span className="font-medium text-[#1f3350]">學系優勢</span>
        </div>
        <h1 className="font-serif-tc text-[24px] font-bold tracking-tight text-[#1f3350] sm:text-[30px]">學系優勢分析</h1>
        <p className="text-[15px] text-[#64748b]">選一個系，只和教育部分類相同學類的系所比較，看哪些公開指標表現較好、哪些較弱。</p>
      </header>
      {error && <div className="rounded-xl border border-[#e07a2e]/40 bg-[#e07a2e]/10 px-4 py-3 text-[14.5px] text-[#9a4a12]">{error}</div>}
      {loading && <div className="py-10 text-center text-[15px] text-[#64748b]">計算中…（第一次會下載幾張報表，約需十幾秒）</div>}

      {!loading && data && focusDept && (
        <>
          <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
            <h2 className="text-[20px] font-bold leading-snug text-[#1f3350]">
              {focusDept.dname}：{results.filter((r) => r.me).length} 項指標中，{strengths.length} 項在同類排前三分之一，{weak.length} 項排後三分之一
            </h2>
            <p className="mt-1 text-[13.5px] text-[#94a3b8]">
              只含教育部校務公開平台有系所別資料的指標；各指標用該指標最新一個學年度。同類系所少於 {MIN_PEERS} 個時不排名。
            </p>
          </section>

          {strengths.length > 0 && (
            <div>
              <h3 className="mb-2 text-[17px] font-bold text-[#2a9d8f]">表現較好的指標</h3>
              <div className="grid gap-3 md:grid-cols-2">{strengths.map((r) => <Card key={r.ind.id} r={r} tone="good" />)}</div>
            </div>
          )}
          {weak.length > 0 && (
            <div>
              <h3 className="mb-2 text-[17px] font-bold text-[#d1495b]">相對較弱的指標</h3>
              <div className="grid gap-3 md:grid-cols-2">{weak.map((r) => <Card key={r.ind.id} r={r} tone="bad" />)}</div>
            </div>
          )}
          {mid.length > 0 && (
            <div>
              <h3 className="mb-2 text-[17px] font-bold text-[#64748b]">落在中間或無法排名</h3>
              <div className="grid gap-3 md:grid-cols-2">{mid.map((r) => <Card key={r.ind.id} r={r} tone="mid" />)}</div>
            </div>
          )}
          {none.length > 0 && (
            <p className="text-[14px] text-[#94a3b8]">這個系在「{none.map((r) => r.ind.name).join('、')}」沒有資料（可能是當年度沒有該學制的資料）。</p>
          )}
        </>
      )}
      </div>
      </div>
    </div>
  );
}
