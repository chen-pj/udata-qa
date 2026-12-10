import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
// 台灣光點地圖（three.js）只在點到「台灣地圖」時才下載，首頁不會變慢
const GlowMapView = lazy(() => import('./GlowMapView').then((m) => ({ default: m.GlowMapView })));
import type {
  CatalogColumn,
  ChartTabKey,
  CompositionSlice,
  SchoolMetricRow,
  TrendPoint,
} from '../types';
import {
  computePearsonR,
  formatMetricValue,
  TUNGHAI_CODE,
} from '../utils/catalogUtils';

interface ChartsPanelProps {
  activeTab: ChartTabKey;
  onSelectTab: (tab: ChartTabKey) => void;
  availability: Record<ChartTabKey, { enabled: boolean; reason?: string }>;
  metricCols: CatalogColumn[];
  selectedMetric: CatalogColumn | null;
  onChangeMetric: (colName: string) => void;
  secondaryMetric: CatalogColumn | null;
  onChangeSecondaryMetric: (colName: string) => void;
  rankingRows: SchoolMetricRow[];
  trendPoints: TrendPoint[];
  composition: { titleHint: string; slices: CompositionSlice[] };
  year: string | number;
  timeColLabel: string;
  peerGroupLabel: string;
  focusSchoolCode: string;
  focusSchoolName: string;
  loading: boolean;
  /** 系所層級未選系所：排名是焦點學校自己的各系 */
  deptMode?: boolean;
  /** 學制、日間/進修、系所等篩選說明 */
  scopeNote?: string;
}

const CHART_TABS: { key: ChartTabKey; label: string }[] = [
  { key: 'ranking', label: '排名' },
  { key: 'trend', label: '趨勢' },
  { key: 'distribution', label: '分布' },
  { key: 'composition', label: '組成' },
  { key: 'relationship', label: '關係' },
  { key: 'scene3d', label: '台灣地圖' },
];

const DONUT_PALETTE = [
  '#1f3350',
  '#e07a2e',
  '#2f80ed',
  '#7f9c8c',
  '#c9a54c',
  '#5a7da8',
  '#9db5a7',
  '#d98b4e',
];

function shortSchoolName(name: string): string {
  // 只去掉「國立」與財團法人前綴；不截字，避免「中央大學」變成「中央大」
  return name.replace(/^.*學校財團法人/, '').replace(/^國立/, '');
}
const unitSuffix = (c: CatalogColumn) =>
  c.unit && !c.name.includes(c.unit.replace('％', '%')) && !c.name.includes(c.unit) ? ` (${c.unit})` : '';
/** 依數值算名次（同分同名次） */
const tieRank = (rows: SchoolMetricRow[], v: number) => 1 + rows.filter((r) => r.value > v).length;

function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) return [min];
  const range = max - min;
  const rawStep = range / Math.max(count - 1, 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let stepMult = 1;
  if (norm > 5) stepMult = 10;
  else if (norm > 2) stepMult = 5;
  else if (norm > 1) stepMult = 2;
  const step = stepMult * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.001; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return ticks;
}

export const ChartsPanel: React.FC<ChartsPanelProps> = ({
  activeTab,
  onSelectTab,
  availability,
  metricCols,
  selectedMetric,
  onChangeMetric,
  secondaryMetric,
  onChangeSecondaryMetric,
  rankingRows,
  trendPoints,
  composition,
  year,
  timeColLabel,
  peerGroupLabel,
  focusSchoolCode,
  focusSchoolName,
  loading,
  deptMode = false,
  scopeNote = '',
}) => {
  const [hoverRanking, setHoverRanking] = useState<{
    row: SchoolMetricRow;
    rank: number;
    x: number;
    y: number;
  } | null>(null);
  const [hoverTrend, setHoverTrend] = useState<TrendPoint | null>(null);
  const [hoverBin, setHoverBin] = useState<{
    start: number;
    end: number;
    count: number;
    hasThu: boolean;
    schools: string[];
  } | null>(null);
  const [hoverSlice, setHoverSlice] = useState<CompositionSlice | null>(null);
  const [hoverScatter, setHoverScatter] = useState<{
    row: SchoolMetricRow;
    x: number;
    y: number;
  } | null>(null);
  // 滑鼠位置：提示框跟著游標
  const [mouse, setMouse] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const tipStyle: React.CSSProperties = {
    position: 'fixed',
    left: mouse.x + 16 + 320 > window.innerWidth ? mouse.x - 16 - 320 : mouse.x + 16,
    top: Math.min(mouse.y + 16, window.innerHeight - 110),
    width: 320,
    zIndex: 60,
    pointerEvents: 'none',
  };
  const [showAllRanks, setShowAllRanks] = useState(false);
  const [is3DFullscreen, setIs3DFullscreen] = useState(false);

  const tunghaiIndex = useMemo(
    () => rankingRows.findIndex((r) => r.schoolCode === TUNGHAI_CODE),
    [rankingRows],
  );
  const focusIndex = useMemo(
    () => rankingRows.findIndex((r) => r.schoolCode === focusSchoolCode),
    [rankingRows, focusSchoolCode],
  );

  // Histogram bins calculation
  const histogramData = useMemo(() => {
    if (rankingRows.length === 0) return null;
    const vals = rankingRows.map((r) => r.value);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const focusRow =
      rankingRows.find((r) => r.schoolCode === TUNGHAI_CODE) ||
      rankingRows.find((r) => r.schoolCode === focusSchoolCode) ||
      null;

    const binCount = Math.min(12, Math.max(6, Math.ceil(Math.sqrt(vals.length))));
    const span = maxVal - minVal;
    const padSpan = span === 0 ? 1 : span;
    const step = padSpan / binCount;

    const bins = Array.from({ length: binCount }, (_, i) => {
      const start = minVal + i * step;
      const end = i === binCount - 1 ? maxVal : minVal + (i + 1) * step;
      return {
        index: i,
        start,
        end,
        count: 0,
        hasThu: false,
        schools: [] as string[],
      };
    });

    for (const r of rankingRows) {
      let bIdx = span === 0 ? 0 : Math.floor((r.value - minVal) / step);
      if (bIdx >= binCount) bIdx = binCount - 1;
      if (bIdx < 0) bIdx = 0;
      bins[bIdx].count += 1;
      bins[bIdx].schools.push(r.schoolName);
      if (r.schoolCode === TUNGHAI_CODE) {
        bins[bIdx].hasThu = true;
      }
    }

    let percentileAbove: number | null = null;
    let thuBin: (typeof bins)[0] | null = null;
    if (focusRow && rankingRows.length > 1) {
      const lowerCount = rankingRows.filter((r) => r.value < focusRow.value).length;
      percentileAbove = (lowerCount / (rankingRows.length - 1)) * 100;
      thuBin = bins.find((b) => b.hasThu) || null;
    }

    return {
      bins,
      maxCount: Math.max(...bins.map((b) => b.count), 1),
      percentileAbove,
      thuBin,
      focusRow,
    };
  }, [rankingRows, focusSchoolCode]);

  // Scatter & Pearson r calculation
  const scatterData = useMemo(() => {
    const valid = rankingRows.filter(
      (r) => r.secondaryValue !== undefined && !Number.isNaN(r.secondaryValue),
    );
    if (valid.length < 3) return null;
    const xs = valid.map((r) => r.secondaryValue as number);
    const ys = valid.map((r) => r.value);
    const r = computePearsonR(xs, ys);

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    // Linear regression line y = a + b*x
    const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
    const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY);
      den += (xs[i] - meanX) ** 2;
    }
    const slope = den !== 0 ? num / den : 0;
    const intercept = meanY - slope * meanX;

    return {
      points: valid,
      r,
      minX,
      maxX,
      minY,
      maxY,
      slope,
      intercept,
    };
  }, [rankingRows]);

  // Conclusion Title (Rule 4: every chart title directly states the conclusion)
  const conclusionTitle = useMemo(() => {
    if (!selectedMetric) return '尚無可顯示的數值欄位';
    const thuRow = tunghaiIndex >= 0 ? rankingRows[tunghaiIndex] : null;
    const focusRow = focusIndex >= 0 ? rankingRows[focusIndex] : null;
    const subjectName = thuRow ? '東海' : focusSchoolName;
    const subjectRow = thuRow || focusRow;
    const subjectRank = subjectRow ? tieRank(rankingRows, subjectRow.value) : 0;

    if (deptMode && (activeTab === 'ranking' || activeTab === 'distribution')) {
      if (rankingRows.length === 0) return `${focusSchoolName}目前條件下沒有各系資料`;
      const top = rankingRows[0];
      return `${focusSchoolName.replace(/^國立/, '').replace(/大學$/, '')}各系：最高 ${top.schoolName} ${formatMetricValue(top.value, selectedMetric)}（共 ${rankingRows.length} 系）`;
    }
    if (activeTab === 'ranking' || activeTab === 'scene3d') {
      if (rankingRows.length === 0) return `目前篩選條件下無可比較學校資料`;
      if (subjectRow) {
        const perDept = rankingRows.some((r) => r.deptNames);
        return `${subjectName}${subjectRow.deptNames ? subjectRow.deptNames : ''} ${formatMetricValue(subjectRow.value, selectedMetric)}｜${peerGroupLabel}第 ${subjectRank} 名（共 ${rankingRows.length} ${perDept ? '系' : '校'}）`;
      }
      return `${peerGroupLabel}共 ${rankingRows.length} 校比較（${subjectName}無此年度資料）`;
    }

    if (activeTab === 'trend') {
      const validPoints = trendPoints.filter((p) => p.focusValue !== null);
      if (validPoints.length === 0) return `${peerGroupLabel}歷年趨勢（無焦點學校資料）`;
      const latest = validPoints[validPoints.length - 1];
      const valStr = formatMetricValue(latest.focusValue, selectedMetric);
      if (latest.peerMedian !== null && latest.focusValue !== null) {
        const cmp =
          latest.focusValue > latest.peerMedian
            ? '高於'
            : latest.focusValue < latest.peerMedian
              ? '低於'
              : '等於';
        return `${subjectName} ${latest.year} ${timeColLabel} ${valStr}｜${cmp}${peerGroupLabel}中位數 ${formatMetricValue(latest.peerMedian, selectedMetric)}`;
      }
      return `${subjectName}歷年趨勢：${latest.year} ${timeColLabel} ${valStr}`;
    }

    if (activeTab === 'distribution') {
      if (!histogramData) return '尚無分布資料';
      if (histogramData.percentileAbove !== null && histogramData.thuBin) {
        const pct = histogramData.percentileAbove.toFixed(1);
        const lowStr = formatMetricValue(histogramData.thuBin.start, selectedMetric);
        const highStr = formatMetricValue(histogramData.thuBin.end, selectedMetric);
        return `高於 ${pct}% 的學校｜東海位於 ${lowStr}～${highStr} 區間`;
      }
      return `${peerGroupLabel}數值分布（共 ${rankingRows.length} ${deptMode ? '系' : '校'}）`;
    }

    if (activeTab === 'composition') {
      if (composition.slices.length === 0) return '目前條件無組成細項資料';
      const top = composition.slices[0];
      return `${focusSchoolName}${composition.titleHint ? composition.titleHint : '組成'}：「${top.label}」佔 ${top.percentage.toFixed(1)}%（最大宗）`;
    }

    if (activeTab === 'relationship') {
      if (!scatterData || scatterData.r === null || !secondaryMetric) {
        return '尚無足夠雙指標資料以計算相關性';
      }
      const rVal = scatterData.r;
      const absR = Math.abs(rVal);
      const strength = absR >= 0.7 ? '高度' : absR >= 0.4 ? '中度' : absR >= 0.2 ? '低度' : '極微弱';
      const dir = rVal >= 0 ? '正相關' : '負相關';
      return `${secondaryMetric.name}與${selectedMetric.name}呈${strength}${dir}（r = ${rVal.toFixed(2)}）`;
    }

    return selectedMetric.name;
  }, [
    activeTab,
    selectedMetric,
    secondaryMetric,
    rankingRows,
    tunghaiIndex,
    focusIndex,
    focusSchoolName,
    peerGroupLabel,
    trendPoints,
    timeColLabel,
    histogramData,
    composition,
    scatterData,
    deptMode,
  ]);

  // 預設只畫前 20 名＋東海／焦點學校；可展開全部
  const displayRows = useMemo(() => {
    if (showAllRanks || rankingRows.length <= 22) return rankingRows;
    const top = rankingRows.slice(0, 20);
    const extra = rankingRows.slice(20).filter((r) => r.schoolCode === TUNGHAI_CODE || r.schoolCode === focusSchoolCode);
    return [...top, ...extra];
  }, [rankingRows, showAllRanks, focusSchoolCode]);

  // Ranking chart geometry & clustered dot-plot rule
  const rankingVisual = useMemo(() => {
    if (displayRows.length === 0) return null;
    const vals = displayRows.map((r) => r.value);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const span = maxVal - minVal;

    // Clustered values rule: e.g. rates 95~100% -> switch to Dot Plot and do not start X axis at 0
    const isClustered =
      minVal > 0 &&
      maxVal > 0 &&
      span / maxVal < 0.3;

    const xMin = isClustered ? Math.max(0, minVal - span * 0.16) : Math.min(0, minVal);
    const xMax = isClustered ? maxVal + span * 0.08 : maxVal * 1.06;
    const safeRange = Math.max(xMax - xMin, 1e-6);

    // Display cap: if > 32 schools, keep Tunghai + Focus + top 26 + bottom 4 (or scrollable list)
    // Better yet: allow scrolling vertically inside the chart container so ALL schools are inspectable!
    return {
      isClustered,
      xMin,
      xMax,
      safeRange,
      ticks: niceTicks(xMin, xMax, 5),
    };
  }, [displayRows]);

  // 依容器實際寬度畫 SVG，字才會與頁面其他文字同大小（不隨縮放放大）
  const secRef = useRef<HTMLElement>(null);
  const [boxW, setBoxW] = useState(860);
  useEffect(() => {
    const el = secRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(Math.max(520, Math.round(el.clientWidth - 56))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <section ref={secRef} className="rounded-2xl border border-[#e5e1d8] bg-white p-5 sm:p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
      {/* Top Row: Conclusion Title + Chart Type Tabs */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-medium text-[#7f9c8c]">
            {year} {timeColLabel} · {deptMode ? `${focusSchoolName}各系` : peerGroupLabel}{scopeNote ? ` · ${scopeNote}` : ''}
            {selectedMetric ? ` · ${selectedMetric.name}` : ''}
          </p>
          <h2 className="mt-1 font-serif-tc text-xl sm:text-2xl font-bold text-[#1f3350] leading-snug">
            {conclusionTitle}
          </h2>
        </div>

        {/* Chart Type Switcher */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#f4f2ee] p-1 shrink-0">
          {CHART_TABS.map((tab) => {
            const state = availability[tab.key];
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                disabled={!state.enabled}
                title={state.enabled ? tab.label : state.reason}
                onClick={() => state.enabled && onSelectTab(tab.key)}
                className={`rounded-lg px-3 py-1.5 text-[14.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  !state.enabled
                    ? 'cursor-not-allowed text-[#94a3b8]/65'
                    : isActive
                      ? 'bg-[#1f3350] text-white shadow-xs'
                      : 'text-[#475569] hover:bg-white/70 hover:text-[#1f3350]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Metric Column Selector (when multiple numeric columns exist) */}
      {metricCols.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-[#f0ede6] pt-3 text-[14.5px]">
          <div className="flex items-center gap-2">
            <label htmlFor="metric-select" className="font-medium text-[#64748b] whitespace-nowrap">
              {activeTab === 'relationship' ? '縱軸指標 (Y)：' : '顯示欄位：'}
            </label>
            <select
              id="metric-select"
              value={selectedMetric?.name || ''}
              onChange={(e) => onChangeMetric(e.target.value)}
              className="rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-2.5 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:outline-none"
            >
              {metricCols.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                  {unitSuffix(c)}
                </option>
              ))}
            </select>
          </div>

          {activeTab === 'relationship' && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="secondary-metric-select"
                className="font-medium text-[#64748b] whitespace-nowrap"
              >
                {activeTab === 'relationship' ? '橫軸指標 (X)：' : '對照指標 (X)：'}
              </label>
              <select
                id="secondary-metric-select"
                value={secondaryMetric?.name || ''}
                onChange={(e) => onChangeSecondaryMetric(e.target.value)}
                className="rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-2.5 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:outline-none"
              >
                {metricCols.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                    {unitSuffix(c)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Main Chart Body */}
      <div className="mt-5" onMouseMove={(e) => setMouse({ x: e.clientX, y: e.clientY })}>
        {loading ? (
          <div className="flex h-[360px] items-center justify-center rounded-xl bg-[#faf9f6] border border-[#f0ede6]">
            <div className="flex items-center gap-3 text-sm text-[#64748b]">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#1f3350] border-t-transparent" />
              正在從報表查詢資料…
            </div>
          </div>
        ) : activeTab === 'scene3d' ? (
          <Suspense fallback={<div className="flex h-[360px] items-center justify-center text-[14.5px] text-[#64748b]">載入地圖中…</div>}>
            <GlowMapView
              rows={rankingRows}
              metricCol={selectedMetric}
              year={year}
              peerGroupLabel={peerGroupLabel}
              focusSchoolCode={focusSchoolCode}
              isFullscreen={is3DFullscreen}
              onToggleFullscreen={() => setIs3DFullscreen((v) => !v)}
            />
          </Suspense>
        ) : activeTab === 'ranking' ? (
          rankingRows.length === 0 || !rankingVisual ? (
            <EmptyChart message="此篩選條件下查無學校數值資料" />
          ) : (
            <div className="relative">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[14.5px] text-[#64748b]">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#e07a2e]" />
                    東海大學
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#2f80ed]" />
                    {peerGroupLabel}
                  </span>
                  {focusSchoolCode !== TUNGHAI_CODE && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#c9a54c]" />
                      {focusSchoolName}
                    </span>
                  )}
                </div>
                <span className="flex items-center gap-3">
                  {rankingVisual.isClustered && <span>數值接近，橫軸不從 0 開始</span>}
                  {rankingRows.length > 22 && (
                    <button type="button" onClick={() => setShowAllRanks((v) => !v)}
                      className="rounded-md border border-[#e5e1d8] px-2 py-0.5 text-[#1f3350] hover:border-[#c9a54c]">
                      {showAllRanks ? '只看前 20 名' : `顯示全部 ${rankingRows.length} ${deptMode || rankingRows.some((r) => r.deptNames) ? '系' : '校'}`}
                    </button>
                  )}
                </span>
              </div>

              <div className="table-scroll max-h-[430px] overflow-y-auto pr-1">
                {(() => {
                  const rowH = 26;
                  const topPad = 14;
                  const bottomPad = 32;
                  // 標籤（含系名）較長時，左側留更多空間
                  const maxLabel = Math.max(...displayRows.map((r) => shortSchoolName(r.schoolName).length + (r.deptNames ? Math.min(r.deptNames.length, 18) + 1 : 0) + 4));
                  const leftPad = Math.min(420, Math.max(150, maxLabel * 13 + 16));
                  const rightPad = 76;
                  const svgW = boxW;
                  const plotW = svgW - leftPad - rightPad;
                  const svgH = topPad + displayRows.length * rowH + bottomPad;
                  const xPos = (val: number) =>
                    leftPad + ((val - rankingVisual.xMin) / rankingVisual.safeRange) * plotW;

                  return (
                    <svg
                      viewBox={`0 0 ${svgW} ${svgH}`}
                      className="w-full h-auto block select-none"
                    >
                      {/* Vertical grid ticks */}
                      {rankingVisual.ticks.map((t) => {
                        const x = xPos(t);
                        if (x < leftPad - 2 || x > svgW - rightPad + 2) return null;
                        return (
                          <g key={t}>
                            <line
                              x1={x}
                              y1={topPad}
                              x2={x}
                              y2={svgH - bottomPad}
                              stroke="#ece8df"
                              strokeDasharray="3 3"
                            />
                            <text
                              x={x}
                              y={svgH - bottomPad + 16}
                              textAnchor="middle"
                              className="fill-[#64748b] text-[13px] tabular-nums"
                            >
                              {formatMetricValue(t, selectedMetric ?? undefined)}
                            </text>
                          </g>
                        );
                      })}

                      {displayRows.map((row, idx) => {
                        const y = topPad + idx * rowH;
                        const rank = tieRank(rankingRows, row.value);
                        const cy = y + rowH / 2;
                        const isThu = row.schoolCode === TUNGHAI_CODE;
                        const isFocusOnly = row.isFocus && !isThu;
                        const fill = isThu ? '#e07a2e' : isFocusOnly ? '#c9a54c' : '#2f80ed';
                        const valX = xPos(row.value);
                        const zeroX = xPos(Math.max(rankingVisual.xMin, 0));

                        return (
                          <g
                            key={row.schoolCode + (row.deptNames || '')}
                            className="cursor-pointer"
                            onMouseEnter={() =>
                              setHoverRanking({ row, rank, x: valX, y: cy })
                            }
                            onMouseLeave={() => setHoverRanking(null)}
                          >
                            {/* 整列都可滑過，不必剛好指到點或長條 */}
                            <rect x={0} y={y} width={svgW} height={rowH} fill="transparent" />
                            {isThu && (
                              <rect
                                x={0}
                                y={y + 1}
                                width={svgW}
                                height={rowH - 2}
                                rx={4}
                                fill="#e07a2e"
                                fillOpacity={0.08}
                              />
                            )}
                            <text
                              x={leftPad - 10}
                              y={cy + 4}
                              textAnchor="end"
                              className={`text-[14px] ${
                                isThu
                                  ? 'fill-[#e07a2e] font-bold'
                                  : isFocusOnly
                                    ? 'fill-[#9a7622] font-semibold'
                                    : 'fill-[#334155]'
                              }`}
                            >
                              {idx >= 20 && !showAllRanks ? `（第 ${rank} 名）` : `${rank}. `}{shortSchoolName(row.schoolName)}{row.deptNames ? `・${row.deptNames}` : ''}
                            </text>

                            {rankingVisual.isClustered ? (
                              <>
                                <line
                                  x1={leftPad}
                                  y1={cy}
                                  x2={valX}
                                  y2={cy}
                                  stroke={isThu ? '#e07a2e' : '#e2ddd3'}
                                  strokeWidth={isThu ? 2 : 1}
                                />
                                <circle
                                  cx={valX}
                                  cy={cy}
                                  r={isThu || isFocusOnly ? 5.5 : 4}
                                  fill={fill}
                                  stroke="#ffffff"
                                  strokeWidth={1.5}
                                />
                              </>
                            ) : (
                              <rect
                                x={Math.min(zeroX, valX)}
                                y={y + 5}
                                width={Math.max(Math.abs(valX - zeroX), 2)}
                                height={rowH - 10}
                                rx={3}
                                fill={fill}
                                fillOpacity={isThu ? 1 : 0.85}
                              />
                            )}

                            <text
                              x={Math.min(valX + 8, svgW - rightPad + 6)}
                              y={cy + 4}
                              className={`text-[13.5px] tabular-nums ${
                                isThu ? 'fill-[#e07a2e] font-bold' : 'fill-[#475569]'
                              }`}
                            >
                              {formatMetricValue(row.value, selectedMetric ?? undefined)}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  );
                })()}
              </div>

              {hoverRanking && (
                <div style={tipStyle} className="rounded-lg border border-[#e5e1d8] bg-white/95 px-3 py-2 text-[14.5px] text-[#1f2937] shadow-lg flex flex-col gap-1">
                  <span className="font-semibold text-[#1f3350]">
                    第 {hoverRanking.rank} 名 · {hoverRanking.row.schoolName}{hoverRanking.row.deptNames ? ` ${hoverRanking.row.deptNames}` : ''}
                    {[hoverRanking.row.ownership, hoverRanking.row.city || hoverRanking.row.region].filter(Boolean).length > 0
                      ? `（${[hoverRanking.row.ownership, hoverRanking.row.city || hoverRanking.row.region].filter(Boolean).join(' · ')}）`
                      : ''}
                  </span>
                  <span
                    className="tabular-nums font-bold"
                    style={{
                      color: hoverRanking.row.isTunghai ? '#e07a2e' : '#2f80ed',
                    }}
                  >
                    {formatMetricValue(hoverRanking.row.value, selectedMetric ?? undefined)}
                  </span>
                </div>
              )}
            </div>
          )
        ) : activeTab === 'trend' ? (
          trendPoints.length < 2 ? (
            <EmptyChart message="需要至少兩個年度的資料才能繪製趨勢圖" />
          ) : (
            <div>
              <div className="mb-3 flex flex-wrap items-center gap-5 text-[14.5px] text-[#64748b]">
                <span className="inline-flex items-center gap-2">
                  <span className="inline-block h-0.5 w-5 bg-[#e07a2e]" />
                  {focusSchoolName}
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-[#2f80ed]" />
                  {peerGroupLabel}中位數
                </span>
              </div>

              {(() => {
                const svgW = boxW;
                const svgH = 320;
                const padL = 76;
                const padR = 36;
                const padT = 24;
                const padB = 40;
                const plotW = svgW - padL - padR;
                const plotH = svgH - padT - padB;

                const allNums = trendPoints
                  .flatMap((p) => [p.focusValue, p.peerMedian])
                  .filter((v): v is number => v !== null);
                const rawMin = allNums.length ? Math.min(...allNums) : 0;
                const rawMax = allNums.length ? Math.max(...allNums) : 100;
                const span = Math.max(rawMax - rawMin, 1);
                const yMin = rawMin - span * 0.15;
                const yMax = rawMax + span * 0.15;
                const yRange = Math.max(yMax - yMin, 1e-6);

                const xFor = (i: number) =>
                  trendPoints.length === 1
                    ? padL + plotW / 2
                    : padL + (i / (trendPoints.length - 1)) * plotW;
                const yFor = (v: number) => padT + plotH - ((v - yMin) / yRange) * plotH;

                const focusPath = trendPoints
                  .map((p, i) =>
                    p.focusValue !== null ? `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yFor(p.focusValue)}` : null,
                  )
                  .filter(Boolean)
                  .join(' ')
                  .replace(/^L/, 'M');

                const medianPath = trendPoints
                  .map((p, i) =>
                    p.peerMedian !== null ? `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yFor(p.peerMedian)}` : null,
                  )
                  .filter(Boolean)
                  .join(' ')
                  .replace(/^L/, 'M');

                const ticks = niceTicks(yMin, yMax, 5);

                return (
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto block select-none">
                    {ticks.map((t) => {
                      const y = yFor(t);
                      if (y < padT - 4 || y > svgH - padB + 4) return null;
                      return (
                        <g key={t}>
                          <line
                            x1={padL}
                            y1={y}
                            x2={svgW - padR}
                            y2={y}
                            stroke="#ece8df"
                            strokeDasharray="3 3"
                          />
                          <text
                            x={padL - 10}
                            y={y + 4}
                            textAnchor="end"
                            className="fill-[#64748b] text-[13.5px] tabular-nums"
                          >
                            {formatMetricValue(t, selectedMetric ?? undefined)}
                          </text>
                        </g>
                      );
                    })}

                    {medianPath && (
                      <path
                        d={medianPath}
                        fill="none"
                        stroke="#2f80ed"
                        strokeWidth={2.5}
                        strokeDasharray="6 4"
                      />
                    )}
                    {focusPath && (
                      <path
                        d={focusPath}
                        fill="none"
                        stroke="#e07a2e"
                        strokeWidth={3}
                      />
                    )}

                    {trendPoints.map((p, i) => {
                      const x = xFor(i);
                      return (
                        <g
                          key={p.year}
                          className="cursor-pointer"
                          onMouseEnter={() => setHoverTrend(p)}
                          onMouseLeave={() => setHoverTrend(null)}
                        >
                          <rect
                            x={x - 24}
                            y={padT}
                            width={48}
                            height={plotH}
                            fill="transparent"
                          />
                          <text
                            x={x}
                            y={svgH - 14}
                            textAnchor="middle"
                            className="fill-[#475569] text-[14px] tabular-nums"
                          >
                            {p.year}
                          </text>
                          {p.peerMedian !== null && (
                            <circle
                              cx={x}
                              cy={yFor(p.peerMedian)}
                              r={4.5}
                              fill="#2f80ed"
                              stroke="#ffffff"
                              strokeWidth={1.5}
                            />
                          )}
                          {p.focusValue !== null && (
                            <>
                              <circle
                                cx={x}
                                cy={yFor(p.focusValue)}
                                r={6}
                                fill="#e07a2e"
                                stroke="#ffffff"
                                strokeWidth={2}
                              />
                              <text
                                x={x}
                                y={yFor(p.focusValue) - 11}
                                textAnchor="middle"
                                className="fill-[#e07a2e] text-[13.5px] font-bold tabular-nums"
                              >
                                {formatMetricValue(p.focusValue, selectedMetric ?? undefined)}
                              </text>
                            </>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}

              {hoverTrend && (
                <div style={tipStyle} className="rounded-lg border border-[#e5e1d8] bg-white/95 px-3 py-2 text-[14.5px] text-[#1f2937] shadow-lg flex flex-col gap-1 tabular-nums">
                  <span className="font-semibold text-[#1f3350]">
                    {hoverTrend.year} {timeColLabel}（比較學校 {hoverTrend.peerCount} 校）
                  </span>
                  <div className="flex items-center gap-4">
                    <span className="text-[#e07a2e] font-semibold">
                      {focusSchoolName}：{formatMetricValue(hoverTrend.focusValue, selectedMetric ?? undefined)}
                    </span>
                    <span className="text-[#2f80ed] font-semibold">
                      中位數：{formatMetricValue(hoverTrend.peerMedian, selectedMetric ?? undefined)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )
        ) : activeTab === 'distribution' ? (
          !histogramData ? (
            <EmptyChart message="此篩選條件下無分布資料" />
          ) : (
            <div>
              <div className="mb-3 flex flex-wrap items-center gap-4 text-[14.5px] text-[#64748b]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#e07a2e]" />
                  東海大學所在區間
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#2f80ed]" />
                  其他學校區間（縱軸為校數）
                </span>
              </div>

              {(() => {
                const svgW = boxW;
                const svgH = 310;
                const padL = 56;
                const padR = 24;
                const padT = 28;
                const padB = 46;
                const plotW = svgW - padL - padR;
                const plotH = svgH - padT - padB;
                const bins = histogramData.bins;
                const barW = plotW / bins.length;
                const yTicks = niceTicks(0, histogramData.maxCount, 4);

                return (
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto block select-none">
                    {yTicks.map((t) => {
                      const y = padT + plotH - (t / histogramData.maxCount) * plotH;
                      return (
                        <g key={t}>
                          <line
                            x1={padL}
                            y1={y}
                            x2={svgW - padR}
                            y2={y}
                            stroke="#ece8df"
                            strokeDasharray="3 3"
                          />
                          <text
                            x={padL - 8}
                            y={y + 4}
                            textAnchor="end"
                            className="fill-[#64748b] text-[13.5px] tabular-nums"
                          >
                            {Math.round(t)} {deptMode ? '系' : '校'}
                          </text>
                        </g>
                      );
                    })}

                    {bins.map((b, idx) => {
                      const h = (b.count / histogramData.maxCount) * plotH;
                      const x = padL + idx * barW + 4;
                      const w = Math.max(barW - 8, 8);
                      const y = padT + plotH - h;
                      const fill = b.hasThu ? '#e07a2e' : '#2f80ed';
                      return (
                        <g
                          key={b.index}
                          className="cursor-pointer"
                          onMouseEnter={() => setHoverBin(b)}
                          onMouseLeave={() => setHoverBin(null)}
                        >
                          <rect
                            x={x}
                            y={y}
                            width={w}
                            height={Math.max(h, 2)}
                            rx={4}
                            fill={fill}
                            fillOpacity={b.hasThu ? 1 : 0.82}
                          />
                          {b.count > 0 && (
                            <text
                              x={x + w / 2}
                              y={y - 6}
                              textAnchor="middle"
                              className={`text-[14px] tabular-nums ${
                                b.hasThu ? 'fill-[#e07a2e] font-bold' : 'fill-[#475569]'
                              }`}
                            >
                              {b.count}
                            </text>
                          )}
                          <text
                            x={x + w / 2}
                            y={svgH - 22}
                            textAnchor="middle"
                            className="fill-[#64748b] text-[11px] tabular-nums"
                          >
                            {formatMetricValue(b.start, selectedMetric ?? undefined)}
                          </text>
                          <text
                            x={x + w / 2}
                            y={svgH - 9}
                            textAnchor="middle"
                            className="fill-[#94a3b8] text-[10.5px] tabular-nums"
                          >
                            ～{formatMetricValue(b.end, selectedMetric ?? undefined)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}

              {hoverBin && (
                <div style={tipStyle} className="rounded-lg border border-[#e5e1d8] bg-white/95 px-3 py-2 text-[14.5px] text-[#1f2937] shadow-lg">
                  <span className="font-semibold text-[#1f3350] tabular-nums">
                    區間 {formatMetricValue(hoverBin.start, selectedMetric ?? undefined)}～
                    {formatMetricValue(hoverBin.end, selectedMetric ?? undefined)}（{hoverBin.count} {deptMode ? '系' : '校'}）：
                  </span>
                  <span className="text-[#475569]">
                    {hoverBin.schools.slice(0, 8).join('、')}
                    {hoverBin.schools.length > 8 ? ` 等 ${hoverBin.schools.length} ${deptMode ? "系" : "校"}` : ''}
                  </span>
                </div>
              )}
            </div>
          )
        ) : activeTab === 'composition' ? (
          composition.slices.length === 0 ? (
            <EmptyChart message="此報表沒有可供拆分的細項欄位或學制/性別結構" />
          ) : (
            <div className="grid grid-cols-1 items-center gap-6 md:grid-cols-12">
              <div className="md:col-span-5 flex justify-center">
                {(() => {
                  const total = composition.slices.reduce((a, b) => a + b.value, 0);
                  let cumAngle = -Math.PI / 2;
                  const cx = 140;
                  const cy = 140;
                  const outerR = 110;
                  const innerR = 64;

                  return (
                    <svg viewBox="0 0 280 280" className="w-64 h-64 select-none">
                      {composition.slices.map((s, idx) => {
                        const angle = total > 0 ? (s.value / total) * Math.PI * 2 : 0;
                        const startA = cumAngle;
                        const endA = cumAngle + angle;
                        cumAngle = endA;

                        // Handle single-100% slice safely
                        if (angle >= Math.PI * 1.999) {
                          return (
                            <circle
                              key={s.label}
                              cx={cx}
                              cy={cy}
                              r={(outerR + innerR) / 2}
                              fill="none"
                              stroke={DONUT_PALETTE[idx % DONUT_PALETTE.length]}
                              strokeWidth={outerR - innerR}
                            />
                          );
                        }

                        const largeArc = angle > Math.PI ? 1 : 0;
                        const x1 = cx + Math.cos(startA) * outerR;
                        const y1 = cy + Math.sin(startA) * outerR;
                        const x2 = cx + Math.cos(endA) * outerR;
                        const y2 = cy + Math.sin(endA) * outerR;
                        const x3 = cx + Math.cos(endA) * innerR;
                        const y3 = cy + Math.sin(endA) * innerR;
                        const x4 = cx + Math.cos(startA) * innerR;
                        const y4 = cy + Math.sin(startA) * innerR;

                        const d = [
                          `M ${x1} ${y1}`,
                          `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
                          `L ${x3} ${y3}`,
                          `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4}`,
                          'Z',
                        ].join(' ');

                        const isHovered = hoverSlice?.label === s.label;

                        return (
                          <path
                            key={s.label}
                            d={d}
                            fill={DONUT_PALETTE[idx % DONUT_PALETTE.length]}
                            stroke="#ffffff"
                            strokeWidth={2}
                            opacity={hoverSlice && !isHovered ? 0.55 : 1}
                            className="cursor-pointer transition-opacity"
                            onMouseEnter={() => setHoverSlice(s)}
                            onMouseLeave={() => setHoverSlice(null)}
                          />
                        );
                      })}
                      <text
                        x={cx}
                        y={cy - 6}
                        textAnchor="middle"
                        className="fill-[#64748b] text-[14px]"
                      >
                        {hoverSlice ? hoverSlice.label.slice(0, 10) : '總計'}
                      </text>
                      <text
                        x={cx}
                        y={cy + 16}
                        textAnchor="middle"
                        className="fill-[#1f3350] text-[16.5px] font-bold tabular-nums"
                      >
                        {hoverSlice
                          ? `${hoverSlice.percentage.toFixed(1)}%`
                          : total.toLocaleString('zh-TW')}
                      </text>
                    </svg>
                  );
                })()}
              </div>

              <div className="md:col-span-7 space-y-2 max-h-[280px] overflow-y-auto pr-1">
                {composition.slices.map((s, idx) => (
                  <div
                    key={s.label}
                    onMouseEnter={() => setHoverSlice(s)}
                    onMouseLeave={() => setHoverSlice(null)}
                    className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[14.5px] transition-colors cursor-pointer ${
                      hoverSlice?.label === s.label
                        ? 'border-[#c9a54c] bg-[#faf8f2]'
                        : 'border-[#f0ede6] bg-[#fcfbf9]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-3 w-3 rounded-sm shrink-0"
                        style={{ backgroundColor: DONUT_PALETTE[idx % DONUT_PALETTE.length] }}
                      />
                      <span className="truncate font-medium text-[#1f2937]">{s.label}</span>
                    </div>
                    <div className="flex items-center gap-3 tabular-nums shrink-0">
                      <span className="text-[#475569]">
                        {Math.round(s.value).toLocaleString('zh-TW')}
                      </span>
                      <span className="w-12 text-right font-semibold text-[#1f3350]">
                        {s.percentage.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        ) : activeTab === 'relationship' ? (
          !scatterData || !secondaryMetric || !selectedMetric ? (
            <EmptyChart message="需要至少兩個數值欄位且具備 3 校以上資料，才能繪製關係散布圖" />
          ) : (
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[14.5px] text-[#64748b]">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#e07a2e]" />
                    東海大學
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#2f80ed]" />
                    {peerGroupLabel}（{scatterData.points.length} 校）
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[#7f9c8c]" />
                    趨勢線
                  </span>
                </div>
                {scatterData.r !== null && (
                  <span className="tabular-nums font-semibold text-[#1f3350]">
                    Pearson 相關係數 r = {scatterData.r.toFixed(3)}
                  </span>
                )}
              </div>

              {(() => {
                const svgW = boxW;
                const svgH = 330;
                const padL = 76;
                const padR = 32;
                const padT = 24;
                const padB = 48;
                const plotW = svgW - padL - padR;
                const plotH = svgH - padT - padB;

                const spanX = Math.max(scatterData.maxX - scatterData.minX, 1e-6);
                const spanY = Math.max(scatterData.maxY - scatterData.minY, 1e-6);
                const xMin = scatterData.minX - spanX * 0.08;
                const xMax = scatterData.maxX + spanX * 0.08;
                const yMin = scatterData.minY - spanY * 0.08;
                const yMax = scatterData.maxY + spanY * 0.08;

                const xFor = (v: number) => padL + ((v - xMin) / (xMax - xMin)) * plotW;
                const yFor = (v: number) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

                const xTicks = niceTicks(xMin, xMax, 5);
                const yTicks = niceTicks(yMin, yMax, 5);

                const regY1 = scatterData.intercept + scatterData.slope * xMin;
                const regY2 = scatterData.intercept + scatterData.slope * xMax;

                return (
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto block select-none">
                    {yTicks.map((t) => {
                      const y = yFor(t);
                      if (y < padT - 4 || y > svgH - padB + 4) return null;
                      return (
                        <g key={`y-${t}`}>
                          <line
                            x1={padL}
                            y1={y}
                            x2={svgW - padR}
                            y2={y}
                            stroke="#ece8df"
                            strokeDasharray="3 3"
                          />
                          <text
                            x={padL - 8}
                            y={y + 4}
                            textAnchor="end"
                            className="fill-[#64748b] text-[13px] tabular-nums"
                          >
                            {formatMetricValue(t, selectedMetric)}
                          </text>
                        </g>
                      );
                    })}

                    {xTicks.map((t) => {
                      const x = xFor(t);
                      if (x < padL - 4 || x > svgW - padR + 4) return null;
                      return (
                        <g key={`x-${t}`}>
                          <line
                            x1={x}
                            y1={padT}
                            x2={x}
                            y2={svgH - padB}
                            stroke="#ece8df"
                            strokeDasharray="3 3"
                          />
                          <text
                            x={x}
                            y={svgH - padB + 16}
                            textAnchor="middle"
                            className="fill-[#64748b] text-[13px] tabular-nums"
                          >
                            {formatMetricValue(t, secondaryMetric)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Axis titles */}
                    <text
                      x={padL + plotW / 2}
                      y={svgH - 6}
                      textAnchor="middle"
                      className="fill-[#475569] text-[14px] font-medium"
                    >
                      {secondaryMetric.name}
                    </text>

                    {/* Regression line */}
                    <line
                      x1={xFor(xMin)}
                      y1={Math.max(padT, Math.min(svgH - padB, yFor(regY1)))}
                      x2={xFor(xMax)}
                      y2={Math.max(padT, Math.min(svgH - padB, yFor(regY2)))}
                      stroke="#7f9c8c"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                    />

                    {/* Peer points first, Tunghai on top */}
                    {scatterData.points
                      .filter((p) => !p.isTunghai)
                      .map((p) => {
                        const px = xFor(p.secondaryValue as number);
                        const py = yFor(p.value);
                        return (
                          <circle
                            key={p.schoolCode}
                            cx={px}
                            cy={py}
                            r={p.isFocus ? 6.5 : 4.8}
                            fill={p.isFocus ? '#c9a54c' : '#2f80ed'}
                            fillOpacity={0.8}
                            stroke="#ffffff"
                            strokeWidth={1.2}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoverScatter({ row: p, x: px, y: py })}
                            onMouseLeave={() => setHoverScatter(null)}
                          />
                        );
                      })}

                    {scatterData.points
                      .filter((p) => p.isTunghai)
                      .map((p) => {
                        const px = xFor(p.secondaryValue as number);
                        const py = yFor(p.value);
                        return (
                          <g
                            key={p.schoolCode}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoverScatter({ row: p, x: px, y: py })}
                            onMouseLeave={() => setHoverScatter(null)}
                          >
                            <circle
                              cx={px}
                              cy={py}
                              r={11}
                              fill="#e07a2e"
                              fillOpacity={0.18}
                            />
                            <circle
                              cx={px}
                              cy={py}
                              r={6.5}
                              fill="#e07a2e"
                              stroke="#ffffff"
                              strokeWidth={2}
                            />
                            <text
                              x={px + 10}
                              y={py + 4}
                              className="fill-[#e07a2e] text-[14px] font-bold"
                            >
                              東海
                            </text>
                          </g>
                        );
                      })}
                  </svg>
                );
              })()}

              {hoverScatter && (
                <div style={tipStyle} className="rounded-lg border border-[#e5e1d8] bg-white/95 px-3 py-2 text-[14.5px] text-[#1f2937] shadow-lg flex flex-col gap-1 tabular-nums">
                  <span className="font-semibold text-[#1f3350]">
                    {hoverScatter.row.schoolName}
                  </span>
                  <div className="flex items-center gap-4">
                    <span>
                      {secondaryMetric.name}：
                      {formatMetricValue(hoverScatter.row.secondaryValue, secondaryMetric)}
                    </span>
                    <span className="font-semibold text-[#1f3350]">
                      {selectedMetric.name}：{formatMetricValue(hoverScatter.row.value, selectedMetric)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )
        ) : null}
      </div>
    </section>
  );
};

const EmptyChart: React.FC<{ message: string }> = ({ message }) => (
  <div className="flex h-[280px] items-center justify-center rounded-xl border border-dashed border-[#e5e1d8] bg-[#faf9f6] p-6 text-center text-sm text-[#64748b]">
    {message}
  </div>
);
