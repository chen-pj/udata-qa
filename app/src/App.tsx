import { DeptStrengths } from './components/DeptStrengths';
import { StatsGuide } from './components/StatsGuide';
import { Overview } from './components/Overview';
import { DeptPicker } from './components/DeptPicker';
import { EXCLUDE_KEY } from './services/duckdbService';
import { SchoolCompare } from './components/SchoolCompare';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, Menu } from 'lucide-react';
import { AiPanel } from './components/AiPanel';
import { ChartsPanel } from './components/ChartsPanel';
import { DataTableCard } from './components/DataTableCard';
import { GuideView } from './components/GuideView';
import { Sidebar } from './components/Sidebar';
import { duckdbEngine } from './services/duckdbService';
import type {
  ExtraFilter,
  CatalogColumn,
  CatalogTable,
  ChartTabKey,
  CompositionSlice,
  DataStatus,
  NavTab,
  PeerGroupKey,
  RawDataResult,
  SchoolInfo,
  SchoolMetricRow,
  TrendPoint,
} from './types';
import {
  DATA_BASE_URL,
  DEFAULT_TABLE_ID,
  filterSchoolsByPeerGroup,
  getBreakdownTextColumns,
  getCompositionNumericSubColumns,
  getMetricColumns,
  groupCatalogTables,
  normalizeCatalog,
  normalizeSchools,
  PEER_GROUP_OPTIONS,
  PEER_SCOPE_OPTIONS,
  joinPeerGroup,
  splitPeerGroup,
  type PeerOwn,
  type PeerScope,
  pickDefaultMetricColumn,
  TUNGHAI_CODE,
} from './utils/catalogUtils';

export default function App() {
  const [navTab, setNavTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [navMenuOpen, setNavMenuOpen] = useState(false);
  const [inject, setInject] = useState<{ id: number; q: string } | null>(null);
  const pendingMetric = useRef<string | null>(null);
  const openIndicator = (tableId: string, colName: string, own: 'private' | 'any') => {
    const g = groupCatalogTables(tables).find((x) => x.levels.some((l) => l.id === tableId));
    if (!g) return;
    setPeerGroup(own === 'private' ? 'private_general' : 'general');
    setChartTab('ranking');
    if (g.key === selectedGroupKey && selectedLevelId === tableId) setMetricColName(colName);
    else { pendingMetric.current = colName; setSelectedGroupKey(g.key); setSelectedLevelId(tableId); }
    setNavTab('browse');
  };
  const askAi = (q: string) => { setInject({ id: Date.now(), q }); setNavTab('ai'); };
  // 標題捲出畫面後，篩選列上方顯示精簡的指標名稱
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const [titleHidden, setTitleHidden] = useState(false);
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setTitleHidden(!e.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  });

  // Catalog & schools state
  const [dataStatus, setDataStatus] = useState<DataStatus>('loading');
  const [dataError, setDataError] = useState<string | null>(null);
  const [tables, setTables] = useState<CatalogTable[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [schools, setSchools] = useState<SchoolInfo[]>([]);

  // Selection state
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [selectedLevelId, setSelectedLevelId] = useState<string | null>(null);
  const [selectedYear, setSelectedYear] = useState<string | number>('');
  const [availableYears, setAvailableYears] = useState<(string | number)[]>([]);
  const [peerGroup, setPeerGroup] = useState<PeerGroupKey>('private_general');
  const [focusSchoolCode, setFocusSchoolCode] = useState<string>(TUNGHAI_CODE);
  const [selectedDept, setSelectedDept] = useState<string>('');
  // 學制層級、系所層級：學制與日間/進修篩選（預設日間學士班），避免不同學制混在一起比
  const [progFilters, setProgFilters] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<string[]>([]);

  // Chart state
  const [chartTab, setChartTab] = useState<ChartTabKey>('ranking');
  const [metricColName, setMetricColName] = useState<string>('');
  const [secondaryMetricColName, setSecondaryMetricColName] = useState<string>('');

  // Query results
  const [queryLoading, setQueryLoading] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [rankingRows, setRankingRows] = useState<SchoolMetricRow[]>([]);
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [composition, setComposition] = useState<{
    titleHint: string;
    slices: CompositionSlice[];
  }>({ titleHint: '', slices: [] });
  const [rawResult, setRawResult] = useState<RawDataResult>({ columns: [], rows: [] });
  const [onlyFocusTableRows, setOnlyFocusTableRows] = useState(false);

  const groups = useMemo(() => groupCatalogTables(tables), [tables]);

  const selectedGroup = useMemo(
    () => groups.find((g) => g.key === selectedGroupKey) || groups[0] || null,
    [groups, selectedGroupKey],
  );

  const selectedTable = useMemo(() => {
    if (!selectedGroup) return null;
    return (
      selectedGroup.levels.find((l) => l.id === selectedLevelId) ||
      selectedGroup.levels[0] ||
      null
    );
  }, [selectedGroup, selectedLevelId]);

  const metricCols = useMemo(
    () => (selectedTable ? getMetricColumns(selectedTable) : []),
    [selectedTable],
  );

  const selectedMetric: CatalogColumn | null = useMemo(() => {
    if (metricCols.length === 0) return null;
    return (
      metricCols.find((c) => c.name === metricColName) ||
      (selectedTable ? pickDefaultMetricColumn(selectedTable, metricCols) : metricCols[0])
    );
  }, [metricCols, metricColName, selectedTable]);

  const secondaryMetric: CatalogColumn | null = useMemo(() => {
    if (metricCols.length < 2) return null;
    const found = metricCols.find(
      (c) => c.name === secondaryMetricColName && c.name !== selectedMetric?.name,
    );
    if (found) return found;
    return metricCols.find((c) => c.name !== selectedMetric?.name) || null;
  }, [metricCols, secondaryMetricColName, selectedMetric]);

  const progCols = useMemo(() => {
    if (!selectedTable || selectedTable.levelLabel === '全校') return [] as CatalogColumn[];
    return selectedTable.columns.filter(
      (c) => (c.name === '學制班別' || c.name === '日間/進修') && (c.values?.length ?? 0) > 1,
    );
  }, [selectedTable]);
  // 學制／日夜間篩選（顯示在說明文字）
  const progExtra = useMemo<ExtraFilter[]>(
    () => Object.entries(progFilters).filter(([, v]) => v).map(([col, value]) => ({ col, value })),
    [progFilters],
  );
  // 使用者在清單中取消勾選的「學校＋系所」
  const [excludedDepts, setExcludedDepts] = useState<Set<string>>(new Set());
  const extraFilters = useMemo<ExtraFilter[]>(
    () => (excludedDepts.size ? [...progExtra, { col: EXCLUDE_KEY, value: JSON.stringify([...excludedDepts]) }] : progExtra),
    [progExtra, excludedDepts],
  );
  useEffect(() => setExcludedDepts(new Set()), [selectedDept, selectedTable?.id]);
  const deptMode = selectedTable?.levelLabel === '系所' && !selectedDept;

  const peerSchools = useMemo(
    () => filterSchoolsByPeerGroup(schools, peerGroup),
    [schools, peerGroup],
  );

  const peerGroupLabel = useMemo(
    () => PEER_GROUP_OPTIONS.find((p) => p.key === peerGroup)?.label || '一般大學',
    [peerGroup],
  );

  // School dropdown includes peerSchools + Tunghai if not present
  const schoolOptions = useMemo(() => {
    const map = new Map<string, SchoolInfo>();
    const thu = schools.find((s) => s.code === TUNGHAI_CODE);
    if (thu) map.set(thu.code, thu);
    for (const s of peerSchools) {
      map.set(s.code, s);
    }
    return Array.from(map.values());
  }, [schools, peerSchools]);

  const focusSchoolName = useMemo(() => {
    const found = schools.find((s) => s.code === focusSchoolCode);
    if (found) return found.name;
    return focusSchoolCode === TUNGHAI_CODE ? '東海大學' : focusSchoolCode;
  }, [schools, focusSchoolCode]);

  const loadMetadataFromHttp = useCallback(async () => {
    setDataStatus('loading');
    setDataError(null);
    try {
      const [catRes, schRes] = await Promise.all([
        fetch(`${DATA_BASE_URL}/catalog.json`),
        fetch(`${DATA_BASE_URL}/schools.json`),
      ]);

      if (!catRes.ok || !schRes.ok) {
        setDataError(`讀取遠端資料失敗（catalog: ${catRes.status}, schools: ${schRes.status}）`);
        setDataStatus('missing');
        return;
      }

      const [catJson, schJson] = await Promise.all([catRes.json(), schRes.json()]);
      const { tables: normTables, updatedAt: catDate } = normalizeCatalog(catJson);
      const normSchools = normalizeSchools(schJson);

      if (normTables.length === 0) {
        setDataStatus('missing');
        return;
      }

      setTables(normTables);
      setUpdatedAt(catDate);
      setSchools(normSchools);
      setDataStatus('ready');
    } catch (err) {
      setDataError(err instanceof Error ? err.message : '讀取遠端資料目錄失敗');
      setDataStatus('missing');
    }
  }, []);

  useEffect(() => {
    loadMetadataFromHttp();
  }, [loadMetadataFromHttp]);

  const handleSelectLocalFolder = async (fileList: FileList) => {
    setDataStatus('loading');
    setDataError(null);
    try {
      duckdbEngine.clearCache();
      duckdbEngine.setLocalFiles(fileList);

      const catFile = duckdbEngine.getLocalFile('data/catalog.json');
      const schFile = duckdbEngine.getLocalFile('data/schools.json');
      if (!catFile || !schFile) {
        setDataError('所選資料夾中找不到 catalog.json 或 schools.json');
        setDataStatus('missing');
        return;
      }

      const [catText, schText] = await Promise.all([catFile.text(), schFile.text()]);
      const { tables: normTables, updatedAt: catDate } = normalizeCatalog(
        JSON.parse(catText),
      );
      const normSchools = normalizeSchools(JSON.parse(schText));

      setTables(normTables);
      setUpdatedAt(catDate);
      setSchools(normSchools);
      setDataStatus('ready');
      setNavTab('browse');
    } catch (err) {
      setDataError(err instanceof Error ? err.message : '解析本機資料夾失敗');
      setDataStatus('error');
    }
  };

  // Initialize default indicator: stat_university_registration_rate (新生註冊率)
  useEffect(() => {
    if (groups.length > 0 && (!selectedGroupKey || !groups.some((g) => g.key === selectedGroupKey))) {
      const defaultGroup =
        groups.find((g) => g.levels.some((l) => l.id === DEFAULT_TABLE_ID)) || groups[0];
      const defaultTable =
        defaultGroup.levels.find((l) => l.id === DEFAULT_TABLE_ID) || defaultGroup.levels[0];
      setSelectedGroupKey(defaultGroup.key);
      setSelectedLevelId(defaultTable?.id || null);
    }
  }, [groups, selectedGroupKey]);

  // Reset level, metrics, and years when indicator table changes
  useEffect(() => {
    if (!selectedTable) return;
    let cancelled = false;

    const cols = getMetricColumns(selectedTable);
    const defaultCol = pickDefaultMetricColumn(selectedTable, cols);
    const wantCol = pendingMetric.current ? cols.find((c) => c.name === pendingMetric.current) : null;
    pendingMetric.current = null;
    setMetricColName((wantCol || defaultCol)?.name || '');
    const altCol = cols.find((c) => c.name !== defaultCol?.name);
    setSecondaryMetricColName(altCol?.name || '');
    setSelectedDept('');
    const defaults: Record<string, string> = {};
    if (selectedTable.levelLabel !== '全校') {
      for (const c of selectedTable.columns) {
        const vals = c.values || [];
        if (c.name === '日間/進修' && vals.includes('日間')) defaults[c.name] = '日間';
        if (c.name === '學制班別') defaults[c.name] = vals.find((v) => v === '學士班(日間)') || vals.find((v) => v.includes('學士')) || '';
      }
    }
    setProgFilters(defaults);

    const fallbackYears = [...selectedTable.years].sort(
      (a, b) => Number(String(b).replace(/[^\d]/g, '')) - Number(String(a).replace(/[^\d]/g, '')),
    );
    setAvailableYears(fallbackYears);
    if (fallbackYears.length > 0) {
      setSelectedYear(fallbackYears[0]);
    } else {
      setSelectedYear('');
    }

    // Load Arrow table into DuckDB and sync actual years present in table
    (async () => {
      setQueryLoading(true);
      setQueryError(null);
      try {
        const yearsInTable = await duckdbEngine.getTableYears(selectedTable);
        if (cancelled) return;
        if (yearsInTable.length > 0) {
          setAvailableYears(yearsInTable);
          setSelectedYear((prev) =>
            yearsInTable.some((y) => String(y) === String(prev)) ? prev : yearsInTable[0],
          );
        }
      } catch (err) {
        if (!cancelled) {
          setQueryError(err instanceof Error ? err.message : '載入資料表失敗');
          setQueryLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedTable]);

  // Load departments when at 系所 level
  useEffect(() => {
    if (!selectedTable || selectedTable.levelLabel !== '系所' || selectedYear === '') {
      setDepartments([]);
      setSelectedDept('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const depts = await duckdbEngine.getDepartments(
          selectedTable,
          selectedYear,
          focusSchoolCode,
        );
        if (!cancelled) {
          setDepartments(depts);

        }
      } catch {
        if (!cancelled) setDepartments([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedTable, selectedYear, focusSchoolCode]);

  // Execute DuckDB queries whenever selection/filters change
  useEffect(() => {
    if (!selectedTable || dataStatus !== 'ready') return;
    let cancelled = false;

    (async () => {
      setQueryLoading(true);
      setQueryError(null);
      try {
        await duckdbEngine.ensureTableLoaded(selectedTable);

        if (!selectedMetric) {
          const raw = await duckdbEngine.queryRawTableRows({
            table: selectedTable,
            year: selectedYear,
            peerSchools,
            focusSchoolCode,
            department: selectedTable.levelLabel === '系所' ? selectedDept : undefined,
            extra: extraFilters,
            onlyFocusSchool: onlyFocusTableRows,
          });
          if (!cancelled) {
            setRankingRows([]);
            setTrendPoints([]);
            setComposition({ titleHint: '', slices: [] });
            setRawResult(raw);
            setQueryLoading(false);
          }
          return;
        }

        const deptFilter = selectedTable.levelLabel === '系所' ? selectedDept : undefined;

        const [rankRes, trendRes, compRes, rawRes] = await Promise.all([
          deptMode
            ? duckdbEngine.queryDeptRanking({
                table: selectedTable,
                year: selectedYear,
                metricCol: selectedMetric,
                focusSchoolCode,
                extra: extraFilters,
              })
            : duckdbEngine.querySchoolComparison({
                table: selectedTable,
                year: selectedYear,
                metricCol: selectedMetric,
                secondaryCol: secondaryMetric,
                peerSchools,
                focusSchoolCode,
                department: deptFilter,
                extra: extraFilters,
              }),
          duckdbEngine.queryTrendSeries({
            table: selectedTable,
            metricCol: selectedMetric,
            peerSchools,
            focusSchoolCode,
            department: deptFilter,
            extra: extraFilters,
          }),
          duckdbEngine.queryComposition({
            table: selectedTable,
            year: selectedYear,
            metricCol: selectedMetric,
            focusSchoolCode,
            department: deptFilter,
            extra: extraFilters,
          }),
          duckdbEngine.queryRawTableRows({
            table: selectedTable,
            year: selectedYear,
            peerSchools,
            focusSchoolCode,
            department: deptFilter,
            extra: extraFilters,
            onlyFocusSchool: onlyFocusTableRows,
          }),
        ]);

        if (!cancelled) {
          setRankingRows(rankRes);
          setTrendPoints(trendRes);
          setComposition(compRes);
          setRawResult(rawRes);
          setQueryLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setQueryError(err instanceof Error ? err.message : '查詢報表資料失敗');
          setQueryLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    selectedTable,
    selectedYear,
    selectedMetric,
    secondaryMetric,
    peerSchools,
    focusSchoolCode,
    selectedDept,
    extraFilters,
    deptMode,
    onlyFocusTableRows,
    dataStatus,
  ]);

  // Compute chart tab availability rules from Section 4
  const chartAvailability = useMemo<
    Record<ChartTabKey, { enabled: boolean; reason?: string }>
  >(() => {
    const hasYears = availableYears.length >= 2 || trendPoints.length >= 2;
    const hasBreakdownCols = selectedTable
      ? getBreakdownTextColumns(selectedTable).length > 0 ||
        getCompositionNumericSubColumns(selectedTable).length >= 2
      : false;
    const hasComp = composition.slices.length >= 2 && hasBreakdownCols;
    const hasTwoMetrics = metricCols.length >= 2;

    return {
      ranking: {
        enabled: rankingRows.length > 0,
        reason: '無可比較的單年度學校數值',
      },
      trend: {
        enabled: hasYears && trendPoints.length >= 2,
        reason: '需要 2 個以上年度的資料',
      },
      distribution: {
        enabled: rankingRows.length >= 3,
        reason: '需要至少 3 所學校資料以繪製分布直方圖',
      },
      composition: {
        enabled: hasComp,
        reason: '此表無細項拆分欄或學制／性別結構資料',
      },
      relationship: {
        enabled: !deptMode && hasTwoMetrics && rankingRows.length >= 3,
        reason: '同張報表須具備兩個以上數值欄位',
      },
      scene3d: {
        enabled: !deptMode && rankingRows.length > 0,
        reason: deptMode ? '本校各系都在同一個位置，請先輸入系名改看各校' : '需有比較學校數值',
      },
    };
  }, [availableYears.length, trendPoints.length, selectedTable, metricCols, composition.slices.length, rankingRows.length, deptMode]);

  // Keep active chart tab valid when switching indicators
  useEffect(() => {
    if (!chartAvailability[chartTab].enabled) {
      if (chartAvailability.ranking.enabled) setChartTab('ranking');
      else if (chartAvailability.trend.enabled) setChartTab('trend');
    }
  }, [chartAvailability, chartTab]);

  return (
    <div className="min-h-screen flex flex-col bg-[#f4f2ee] text-[#1f2937]">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[#e5e1d8] bg-white px-4 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          {navTab === 'browse' && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg p-1.5 text-[#1f3350] hover:bg-[#f4f2ee] lg:hidden"
              aria-label="開啟指標目錄"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}
          <span className="font-serif-tc text-[16px] sm:text-xl font-bold tracking-tight text-[#1f3350] whitespace-nowrap truncate">
            東海大學｜校務公開資料
          </span>
        </div>

        {(() => {
          const items = [
            { key: 'overview', label: '總覽' },
            { key: 'browse', label: '資料瀏覽' },
            { key: 'dept', label: '學系優勢' },
            { key: 'stats', label: '統計分析' },
            { key: 'ai', label: 'AI 問答' },
            { key: 'guide', label: '說明' },
          ] as { key: NavTab; label: string }[];
          return (
            <>
              <nav className="hidden items-center gap-7 font-serif-tc text-[17px] font-bold md:flex lg:gap-9">
                {items.map((item) => {
                  const active = navTab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setNavTab(item.key)}
                      className={`relative whitespace-nowrap py-4 outline-none transition-colors focus-visible:underline ${active ? 'text-[#1f3350]' : 'text-[#64748b] hover:text-[#1f3350]'}`}
                    >
                      {item.label}
                      {active && <span className="absolute right-0 bottom-0 left-0 h-0.5 bg-[#c9a54c]" />}
                    </button>
                  );
                })}
              </nav>
              <div className="relative md:hidden">
                <button
                  type="button"
                  onClick={() => setNavMenuOpen((v) => !v)}
                  aria-expanded={navMenuOpen}
                  aria-label="選單"
                  className="flex items-center gap-1.5 whitespace-nowrap font-serif-tc font-bold rounded-lg border border-[#e5e1d8] px-3 py-1.5 text-[16px] font-medium text-[#1f3350]"
                >
                  {items.find((i) => i.key === navTab)?.label}
                  <ChevronDown className={`h-4 w-4 transition-transform ${navMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {navMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setNavMenuOpen(false)} />
                    <div className="absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-xl border border-[#e5e1d8] bg-white py-1 shadow-lg">
                      {items.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => { setNavTab(item.key); setNavMenuOpen(false); }}
                          className={`block w-full px-4 py-3 text-left text-[17px] ${navTab === item.key ? 'bg-[#faf6ec] font-semibold text-[#1f3350]' : 'text-[#475569]'}`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </>
          );
        })()}
      </header>
      <AiPanel
        open={navTab === 'ai'}
        page
        inject={inject}
        onClose={() => setNavTab('browse')}
        tables={tables}
        schools={schools}
        view={selectedTable && selectedGroup ? {
          id: selectedTable.id,
          name: selectedGroup.cleanTitle,
          level: selectedTable.levelLabel,
          year: selectedYear,
          peer: peerGroupLabel,
        } : null}
      />

      {/* Main Layout */}
      <div className="relative flex flex-1 min-h-0">
        {navTab === 'browse' && (
          <Sidebar
            groups={groups}
            selectedGroupKey={selectedGroup?.key || null}
            onSelectGroup={(key) => {
              setSelectedGroupKey(key);
              const target = groups.find((g) => g.key === key);
              if (target) setSelectedLevelId(target.levels[0]?.id || null);
            }}
            updatedAt={updatedAt}
            isOpenMobile={mobileMenuOpen}
            onCloseMobile={() => setMobileMenuOpen(false)}
          />
        )}

        {navTab === 'overview' && <Overview ready={dataStatus === 'ready'} tables={tables} schools={schools} onOpen={openIndicator} />}
        {navTab === 'stats' && <StatsGuide tables={tables} onAsk={askAi} />}
        {navTab === 'dept' && (
          <DeptStrengths
            ready={dataStatus === 'ready'}
            tables={tables}
            schools={schools}
            focusSchoolCode={focusSchoolCode}
            focusSchoolName={focusSchoolName}
          />
        )}
        {navTab !== 'dept' && navTab !== 'stats' && navTab !== 'overview' && <main className="relative flex-1 min-w-0 overflow-x-hidden px-4 py-6 sm:px-8 sm:py-7">
          {/* Subtle top-right sage & gold decorative curves */}
          <svg
            aria-hidden="true"
            viewBox="0 0 600 280"
            className="pointer-events-none absolute top-0 right-0 h-56 w-[460px] opacity-40 select-none"
            fill="none"
          >
            <path
              d="M120 -20 C 260 110, 420 40, 620 170"
              stroke="#7f9c8c"
              strokeWidth="1.5"
              strokeOpacity="0.45"
            />
            <path
              d="M210 -30 C 330 140, 470 70, 630 220"
              stroke="#c9a54c"
              strokeWidth="1.25"
              strokeOpacity="0.45"
            />
            <path
              d="M310 -10 C 410 90, 520 50, 620 120"
              stroke="#7f9c8c"
              strokeWidth="1"
              strokeOpacity="0.3"
            />
          </svg>

          <div className="relative z-10 w-full">
            {dataStatus === 'loading' ? (
              <div className="rounded-2xl border border-[#e5e1d8] bg-white p-12 text-center shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-[#1f3350] border-t-transparent" />
                <p className="mt-3 text-sm text-[#64748b]">正在讀取校務公開資料目錄與學校清單…</p>
              </div>
            ) : dataStatus === 'missing' || dataStatus === 'error' ? (
              navTab === 'guide' ? (
                <GuideView
                  dataStatus={dataStatus}
                  tableCount={tables.length}
                  schoolCount={schools.length}
                  onSelectLocalFolder={handleSelectLocalFolder}
                />
              ) : (
                <section className="mx-auto max-w-2xl rounded-2xl border border-[#e5e1d8] bg-white p-8 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
                  <h1 className="font-serif-tc text-2xl font-bold text-[#1f3350]">
                    尚未載入校務公開資料檔
                  </h1>
                  <p className="mt-3 text-sm leading-relaxed text-[#475569]">
                    本前端會直接讀取網站根目錄的{' '}
                    <code className="rounded bg-[#f4f2ee] px-1.5 py-0.5 text-[14.5px] text-[#1f3350]">
                      data/catalog.json
                    </code>
                    、
                    <code className="rounded bg-[#f4f2ee] px-1.5 py-0.5 text-[14.5px] text-[#1f3350]">
                      data/schools.json
                    </code>{' '}
                    與{' '}
                    <code className="rounded bg-[#f4f2ee] px-1.5 py-0.5 text-[14.5px] text-[#1f3350]">
                      data/tables/&lt;id&gt;.arrow.gz
                    </code>
                    ，不顯示任何虛構或示意數字。
                  </p>
                  {dataError && (
                    <div className="mt-3 rounded-lg border border-[#e07a2e]/40 bg-[#e07a2e]/10 px-3 py-2 text-[14.5px] text-[#9a4a12]">
                      {dataError}
                    </div>
                  )}
                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#1f3350] px-4 py-2.5 text-[14.5px] font-semibold text-white transition-colors hover:bg-[#17283f]">
                      <FolderOpen className="h-4 w-4" />
                      直接選擇本機 data 資料夾載入
                      <input
                        type="file"
                        className="hidden"
                        webkitdirectory=""
                        multiple
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            handleSelectLocalFolder(e.target.files);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={loadMetadataFromHttp}
                      className="rounded-lg border border-[#e5e1d8] bg-white px-4 py-2.5 text-[14.5px] font-medium text-[#1f3350] hover:bg-[#f4f2ee]"
                    >
                      重新偵測根目錄 data/
                    </button>
                  </div>
                </section>
              )
            ) : navTab === 'ai' ? (
              <div />
            ) : navTab === 'guide' ? (
              <GuideView
                dataStatus={dataStatus}
                tableCount={tables.length}
                schoolCount={schools.length}
                onSelectLocalFolder={handleSelectLocalFolder}
              />
            ) : (
              /* 資料瀏覽主畫面 */
              <div className="space-y-5">
                {/* Breadcrumb + Indicator Title + Level Switcher */}
                <header className="space-y-3">
                  {selectedGroup && selectedTable && (
                    <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]">
                      <span>{selectedGroup.category}</span>
                      <ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" />
                      <span className="truncate max-w-[320px]">{selectedGroup.cleanTitle}</span>
                      <ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" />
                      <span className="font-medium text-[#1f3350]">
                        {selectedTable.levelLabel}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <h1 ref={titleRef} className="font-serif-tc text-[24px] sm:text-[30px] font-bold text-[#1f3350] tracking-tight">
                      {selectedGroup?.cleanTitle || '請選擇公開報表指標'}
                    </h1>

                    {/* Level Segmented Control (only when multiple levels exist) */}
                    {selectedGroup && selectedGroup.levels.length > 1 && (
                      <div className="inline-flex items-center gap-1 rounded-xl border border-[#e5e1d8] bg-white p-1 self-start sm:self-auto shrink-0">
                        {selectedGroup.levels.map((lvl) => {
                          const active = lvl.id === selectedTable?.id;
                          return (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setSelectedLevelId(lvl.id)}
                              className={`rounded-lg px-3.5 py-1.5 text-[14.5px] font-medium transition-colors whitespace-nowrap ${
                                active
                                  ? 'bg-[#1f3350] text-white'
                                  : 'text-[#475569] hover:bg-[#f4f2ee] hover:text-[#1f3350]'
                              }`}
                            >
                              {lvl.levelLabel}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </header>

                {/* Filter Bar: Strictly 學年度、比較對象、學校、系所 (only at 系所 level) */}
                <section className="sticky top-[64px] z-20 rounded-2xl border border-[#e5e1d8] bg-white/95 backdrop-blur px-4 py-3.5 shadow-[0_2px_10px_rgba(31,51,80,0.06)]">
                  {titleHidden && selectedGroup && (
                    <div className="mb-2 flex items-center gap-2 border-b border-[#f0ede6] pb-2 font-serif-tc text-[17.5px] font-bold text-[#1f3350]">
                      {selectedGroup.cleanTitle}
                      <span className="rounded-md bg-[#f4f2ee] px-2 py-0.5 font-sans text-[13.5px] font-medium text-[#475569]">{selectedTable?.levelLabel}</span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center lg:gap-5">
                    {/* 1. 學年度 */}
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor="filter-year"
                        className="text-[14.5px] font-medium text-[#64748b] whitespace-nowrap"
                      >
                        {selectedTable?.time_col || '學年度'}
                      </label>
                      <select
                        id="filter-year"
                        value={String(selectedYear)}
                        onChange={(e) => setSelectedYear(e.target.value)}
                        className="w-full lg:w-auto min-w-[110px] rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[14.5px] font-medium text-[#1f3350] tabular-nums focus:border-[#c9a54c] focus:bg-white focus:outline-none"
                      >
                        {availableYears.map((y) => (
                          <option key={String(y)} value={String(y)}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 2. 比較對象：範圍＋公私立（公私立直接列出，一眼看到目前是哪一種） */}
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="filter-peer" className="text-[14.5px] font-medium text-[#64748b] whitespace-nowrap">
                        比較對象
                      </label>
                      <select
                        id="filter-peer"
                        value={splitPeerGroup(peerGroup).scope}
                        onChange={(e) => setPeerGroup(joinPeerGroup(e.target.value as PeerScope, splitPeerGroup(peerGroup).own))}
                        className="min-w-[130px] rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:bg-white focus:outline-none"
                      >
                        {PEER_SCOPE_OPTIONS.map((opt) => (
                          <option key={opt.key} value={opt.key}>{opt.label}</option>
                        ))}
                      </select>
                      <div role="group" aria-label="公私立" className="flex rounded-lg border border-[#e5e1d8] bg-[#faf9f6] p-0.5 text-[14.5px] font-medium">
                        {([['any', '公＋私'], ['private', '私立']] as [PeerOwn, string][]).map(([k, label]) => {
                          const on = splitPeerGroup(peerGroup).own === k;
                          return (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setPeerGroup(joinPeerGroup(splitPeerGroup(peerGroup).scope, k))}
                              className={`rounded-md px-3 py-1 transition-colors ${on ? 'bg-[#1f3350] text-white' : 'text-[#475569] hover:bg-white'}`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 3. 學校 */}
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor="filter-school"
                        className="text-[14.5px] font-medium text-[#64748b] whitespace-nowrap"
                      >
                        學校
                      </label>
                      <select
                        id="filter-school"
                        value={focusSchoolCode}
                        onChange={(e) => setFocusSchoolCode(e.target.value)}
                        className="w-full lg:w-auto min-w-[180px] max-w-[240px] rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:bg-white focus:outline-none"
                      >
                        {schoolOptions.map((s) => (
                          <option key={s.code} value={s.code}>
                            {s.name}
                            {s.code === TUNGHAI_CODE ? '（本校）' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 學制、日間/進修（學制與系所層級） */}
                    {progCols.map((c) => (
                      <div key={c.name} className="flex items-center gap-2">
                        <label className="text-[14.5px] font-medium text-[#64748b] whitespace-nowrap">
                          {c.name === '學制班別' ? '學制' : c.name}
                        </label>
                        <select
                          value={progFilters[c.name] || ''}
                          onChange={(e) => setProgFilters((p) => ({ ...p, [c.name]: e.target.value }))}
                          className="w-full lg:w-auto min-w-[130px] rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:bg-white focus:outline-none"
                        >
                          <option value="">全部</option>
                          {(c.values || []).map((v) => (
                            <option key={v} value={v}>{v}</option>
                          ))}
                        </select>
                      </div>
                    ))}

                    {/* 4. 系所 (only shown when level === '系所') */}
                    {selectedTable?.levelLabel === '系所' && (
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="filter-dept"
                          className="text-[14.5px] font-medium text-[#64748b] whitespace-nowrap"
                        >
                          系所
                        </label>
                        <input
                          id="filter-dept"
                          list="dept-options"
                          defaultValue={selectedDept}
                          key={selectedTable?.id}
                          placeholder="輸入系名或關鍵字（例：環工）"
                          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) setSelectedDept((e.target as HTMLInputElement).value.trim()); }}
                          onBlur={(e) => setSelectedDept(e.target.value.trim())}
                          onChange={(e) => { if (!e.target.value) setSelectedDept(''); else if (departments.includes(e.target.value)) setSelectedDept(e.target.value); }}
                          className="w-full lg:w-auto min-w-[220px] rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[14.5px] font-medium text-[#1f3350] focus:border-[#c9a54c] focus:bg-white focus:outline-none"
                        />
                        <datalist id="dept-options">
                          {departments.map((d) => (
                            <option key={d} value={d} />
                          ))}
                        </datalist>
                        {selectedDept && (
                          <button type="button" onClick={() => { setSelectedDept(''); const el = document.getElementById('filter-dept') as HTMLInputElement | null; if (el) el.value = ''; }}
                            className="text-[13.5px] text-[#64748b] hover:text-[#1f3350] whitespace-nowrap">改看本校各系</button>
                        )}
                      </div>
                    )}
                  </div>
                  {selectedTable?.levelLabel === '系所' && (
                    <DeptPicker
                      ready={dataStatus === 'ready'}
                      table={selectedTable}
                      department={selectedDept}
                      extra={progExtra}
                      excluded={excludedDepts}
                      onChange={setExcludedDepts}
                    />
                  )}
                </section>

                {queryError && (
                  <div className="rounded-xl border border-[#e07a2e]/40 bg-[#e07a2e]/10 px-4 py-3 text-[14.5px] text-[#9a4a12]">
                    {queryError}
                  </div>
                )}

                {/* Main Chart Card */}
                <ChartsPanel
                  activeTab={chartTab}
                  onSelectTab={setChartTab}
                  availability={chartAvailability}
                  metricCols={metricCols}
                  selectedMetric={selectedMetric}
                  onChangeMetric={setMetricColName}
                  secondaryMetric={secondaryMetric}
                  onChangeSecondaryMetric={setSecondaryMetricColName}
                  rankingRows={rankingRows}
                  trendPoints={trendPoints}
                  composition={composition}
                  year={selectedYear}
                  timeColLabel={selectedTable?.time_col || '學年度'}
                  peerGroupLabel={peerGroupLabel}
                  focusSchoolCode={focusSchoolCode}
                  focusSchoolName={focusSchoolName}
                  loading={queryLoading}
                  deptMode={deptMode}
                  scopeNote={[...progExtra.map((f) => f.value), selectedDept].filter(Boolean).join('・')}
                />

                {/* 自選學校逐年比較 */}
                <SchoolCompare
                  ready={dataStatus === 'ready'}
                  schools={schools}
                  table={selectedTable}
                  metric={selectedMetric}
                  focusSchoolCode={focusSchoolCode}
                  focusSchoolName={focusSchoolName}
                  department={selectedTable?.levelLabel === '系所' ? selectedDept : undefined}
                  extra={extraFilters}
                  needDept={selectedTable?.levelLabel === '系所' && !selectedDept}
                  scopeNote={progExtra.map((f) => f.value).join('・')}
                />

                {/* Data Table Card */}
                <DataTableCard
                  title={selectedTable?.cleanTitle || '校務公開資料'}
                  data={rawResult}
                  loading={queryLoading}
                  onlyFocusSchool={onlyFocusTableRows}
                  onToggleOnlyFocusSchool={setOnlyFocusTableRows}
                  focusSchoolName={focusSchoolName}
                  year={selectedYear}
                />
              </div>
            )}
          </div>
        </main>}
      </div>
    </div>
  );
}
