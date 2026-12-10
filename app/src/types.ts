export type NavTab = 'overview' | 'browse' | 'stats' | 'dept' | 'ai' | 'guide';

export type ChartTabKey =
  | 'ranking'
  | 'trend'
  | 'distribution'
  | 'composition'
  | 'relationship'
  | 'scene3d';

export type PeerGroupKey =
  | 'general'
  | 'public_general'
  | 'private_general'
  | 'central_general'
  | 'central_public_general'
  | 'central_private_general'
  | 'all_public'
  | 'all_private'
  | 'all';

export type LevelKey = '校' | '校(含學制班別)' | '系所';

export interface CatalogColumn {
  name: string;
  type: '整數' | '小數' | '文字' | string;
  unit?: string;
  values?: string[];
  /** 不同值太多時：例子與不同值數量 */
  examples?: string[];
  n_distinct?: number;
  /** 縮短前的原始欄名 */
  orig?: string;
}

export interface CatalogTable {
  id: string;
  code: string;
  title: string;
  cleanTitle: string;
  category: string;
  level: string;
  levelLabel: '全校' | '學制' | '系所' | string;
  time_col: string;
  years: (string | number)[];
  columns: CatalogColumn[];
  rows?: number;
  detail_url?: string;
}

export interface IndicatorGroup {
  key: string;
  category: string;
  cleanTitle: string;
  maxYear: string | number | null;
  timeColLabel: string;
  levels: CatalogTable[];
}

export interface SchoolInfo {
  code: string;
  name: string;
  ownership: string; // 公立 / 私立
  schoolType: string; // 一般大學 / 技專校院
  city: string;
  region: string; // 北部 / 中部 / 南部 / 東部 / 離島
}

export interface SchoolMetricRow {
  schoolCode: string;
  schoolName: string;
  ownership: string;
  schoolType: string;
  city: string;
  region: string;
  value: number;
  secondaryValue?: number;
  isTunghai: boolean;
  isFocus: boolean;
  rowCount: number;
  /** 跨校比較學系時，這所學校實際比對到的系所名稱 */
  deptNames?: string;
}

export interface TrendPoint {
  year: string;
  yearNum: number;
  focusValue: number | null;
  peerMedian: number | null;
  peerCount: number;
}

export interface CompositionSlice {
  label: string;
  value: number;
  percentage: number;
}

export interface RawDataResult {
  columns: string[];
  rows: Record<string, unknown>[];
}

export type DataStatus = 'loading' | 'ready' | 'missing' | 'error';

/** 額外篩選條件（例：學制班別 = 學士班(日間)） */
export interface ExtraFilter {
  col: string;
  value: string;
}
