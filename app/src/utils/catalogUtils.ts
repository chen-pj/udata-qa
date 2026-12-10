import type {
  CatalogColumn,
  CatalogTable,
  IndicatorGroup,
  PeerGroupKey,
  SchoolInfo,
} from '../types';

export const TUNGHAI_CODE = '1001';

// 資料與網頁放在同一個網站，用相對路徑；開發時可用 VITE_DATA_BASE 指到正式網站
export const DATA_BASE_URL: string = (import.meta.env.VITE_DATA_BASE as string | undefined) || new URL('data', document.baseURI).href.replace(/\/$/, '');
export const DEFAULT_TABLE_ID = 'stat_university_registration_rate';

export const CATEGORY_ORDER = [
  '學生類',
  '教職類',
  '研究類',
  '校務類',
  '財務類',
  '校務評鑑',
];

export const PEER_GROUP_OPTIONS: { key: PeerGroupKey; label: string; description: string }[] = [
  { key: 'general', label: '一般大學', description: '全國一般大學（含公私立）' },
  { key: 'public_general', label: '公立一般大學', description: '全國公立一般大學' },
  { key: 'private_general', label: '私立一般大學', description: '全國私立一般大學' },
  { key: 'central_general', label: '中部一般大學', description: '中部地區一般大學（含公私立）' },
  { key: 'central_public_general', label: '中部公立一般大學', description: '中部地區公立一般大學' },
  { key: 'central_private_general', label: '中部私立一般大學', description: '中部地區私立一般大學' },
  { key: 'all_public', label: '全部公立學校', description: '全國公立大專校院（含技專）' },
  { key: 'all_private', label: '全部私立學校', description: '全國私立大專校院（含技專）' },
  { key: 'all', label: '全部學校', description: '全國所有大專校院（含一般大學與技專校院）' },
];

export function normalizeLevelLabel(level: string): '全校' | '學制' | '系所' | string {
  const s = (level || '').trim();
  if (s === '校' || s === '全校') return '全校';
  if (s.includes('學制') || s.includes('班別')) return '學制';
  if (s.includes('系所') || s.includes('系(所)')) return '系所';
  if (s.includes('學院')) return '學院';
  return s || '全校';
}

export function levelSortOrder(levelLabel: string): number {
  if (levelLabel === '全校') return 0;
  if (levelLabel === '學制') return 1;
  if (levelLabel === '學院') return 2;
  if (levelLabel === '系所') return 3;
  return 4;
}

export function cleanIndicatorTitle(rawTitle: string, code?: string): string {
  let text = (rawTitle || '').trim();

  if (code) {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`^\\s*${escaped}[\\s\\-_:：.、]*`, 'i'), '');
  }

  // Strip common MOE indicator prefixes like 學12-3., 教1-1., 研3-2., 校10., 財2., 評1.
  text = text.replace(/^\s*[學教研校財評][0-9]+(?:[-_.][0-9]+)?[\s\-_:：.、]*/g, '');

  // Strip statistical level suffixes such as -以「系(所)」統計, -以「校(含學制班別)」統計, -以「校」統計
  text = text
    .replace(
      /[-—–\s]*[（(]?\s*以[「『"']?(?:校\(含學制班別\)|校（含學制班別）|校|全校|系\(所\)|系（所）|系所|學院|學制班別|學制)[」』"']?統計\s*[)）]?/g,
      '',
    )
    .replace(/[（(]\s*(?:校\(含學制班別\)|校（含學制班別）|全校|校|系\(所\)|系所|學院|學制班別|學制)\s*[)）]\s*$/g, '')
    .replace(/[-—–\s]+(?:全校|校|系所|系\(所\)|校\(含學制班別\))\s*$/g, '')
    .trim();

  return text || rawTitle.trim();
}

export function normalizeCatalog(raw: unknown): {
  tables: CatalogTable[];
  updatedAt: string | null;
} {
  let list: Record<string, unknown>[] = [];
  let updatedAt: string | null = null;

  if (Array.isArray(raw)) {
    list = raw as Record<string, unknown>[];
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const rawDate =
      (obj.fetched_at as string) ||
      (obj.updated_at as string) ||
      (obj.updatedAt as string) ||
      (obj.last_updated as string) ||
      (obj.update_date as string) ||
      null;
    if (rawDate) {
      updatedAt = rawDate.includes('T') ? rawDate.split('T')[0] : rawDate;
    }
    const candidate = obj.tables || obj.indicators || obj.items || obj.data;
    if (Array.isArray(candidate)) {
      list = candidate as Record<string, unknown>[];
    }
  }

  const tables: CatalogTable[] = list.map((item) => {
    const id = String(item.id ?? item.table_id ?? item.code ?? '');
    const code = String(item.code ?? '');
    const title = String(item.title ?? item.name ?? id);
    const category = String(item.category ?? '校務類');
    const level = String(item.level ?? '校');
    const timeCol = String(item.time_col ?? item.timeCol ?? '學年度');
    const years = Array.isArray(item.years) ? item.years : [];
    const columnsRaw = Array.isArray(item.columns) ? item.columns : [];
    const columns: CatalogColumn[] = columnsRaw.map((c: unknown) => {
      if (typeof c === 'string') {
        return { name: c, type: '文字' };
      }
      const colObj = c as Record<string, unknown>;
      return {
        name: String(colObj.name ?? colObj.col ?? ''),
        type: String(colObj.type ?? '文字'),
        unit: colObj.unit ? String(colObj.unit) : undefined,
        values: Array.isArray(colObj.values) ? colObj.values.map(String) : undefined,
        examples: Array.isArray(colObj.examples) ? colObj.examples.map(String) : undefined,
        n_distinct: typeof colObj.n_distinct === 'number' ? colObj.n_distinct : undefined,
        orig: colObj.orig ? String(colObj.orig) : undefined,
      };
    });

    return {
      id,
      code,
      title,
      cleanTitle: cleanIndicatorTitle(title, code),
      category,
      level,
      levelLabel: normalizeLevelLabel(level),
      time_col: timeCol,
      years,
      columns,
      rows: typeof item.rows === 'number' ? item.rows : undefined,
      detail_url: item.detail_url ? String(item.detail_url) : undefined,
    };
  });

  return { tables, updatedAt };
}

export function groupCatalogTables(tables: CatalogTable[]): IndicatorGroup[] {
  const map = new Map<string, IndicatorGroup>();

  for (const t of tables) {
    const key = `${t.category}::${t.cleanTitle}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        category: t.category,
        cleanTitle: t.cleanTitle,
        maxYear: null,
        timeColLabel: t.time_col || '學年度',
        levels: [],
      };
      map.set(key, group);
    }
    group.levels.push(t);
  }

  const result = Array.from(map.values()).map((g) => {
    g.levels.sort((a, b) => levelSortOrder(a.levelLabel) - levelSortOrder(b.levelLabel));
    const allYears = g.levels
      .flatMap((l) => l.years)
      .map((y) => ({ raw: y, num: Number(String(y).replace(/[^\d]/g, '')) }))
      .filter((y) => !Number.isNaN(y.num) && y.num > 0)
      .sort((a, b) => b.num - a.num);
    g.maxYear = allYears.length > 0 ? allYears[0].raw : null;
    return g;
  });

  return result;
}

export function normalizeSchools(raw: unknown): SchoolInfo[] {
  let list: Record<string, unknown>[] = [];
  if (Array.isArray(raw)) {
    list = raw as Record<string, unknown>[];
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const candidate = obj.schools || obj.items || obj.data;
    if (Array.isArray(candidate)) {
      list = candidate as Record<string, unknown>[];
    }
  }

  return list.map((s) => ({
    code: String(s.code ?? s.school_code ?? s.學校統計處代碼 ?? s.學校代碼 ?? s.id ?? '').trim(),
    name: String(s.name ?? s.school_name ?? s.學校名稱 ?? '').trim(),
    ownership: String(s.ownership ?? s.設立別 ?? s.public_private ?? '').trim(),
    schoolType: String(s.schoolType ?? s.school_type ?? s.type ?? s.學校類別 ?? '').trim(),
    city: String(s.city ?? s.county ?? s.縣市 ?? s.縣市名稱 ?? '').trim(),
    region: String(s.region ?? s.area ?? s.區域 ?? '').trim(),
  }));
}

export type PeerScope = 'general' | 'central' | 'all';
export type PeerOwn = 'any' | 'public' | 'private';
export const PEER_SCOPE_OPTIONS: { key: PeerScope; label: string }[] = [
  { key: 'general', label: '一般大學' },
  { key: 'central', label: '中部一般大學' },
  { key: 'all', label: '全部學校' },
];
export function splitPeerGroup(key: PeerGroupKey): { scope: PeerScope; own: PeerOwn } {
  const own: PeerOwn = key.includes('public') ? 'public' : key.includes('private') ? 'private' : 'any';
  const scope: PeerScope = key.startsWith('central') ? 'central' : key.startsWith('all') ? 'all' : 'general';
  return { scope, own };
}
export function joinPeerGroup(scope: PeerScope, own: PeerOwn): PeerGroupKey {
  if (scope === 'all') return own === 'public' ? 'all_public' : own === 'private' ? 'all_private' : 'all';
  const base = scope === 'central' ? 'central_' : '';
  return `${base}${own === 'public' ? 'public_' : own === 'private' ? 'private_' : ''}general` as PeerGroupKey;
}

export function filterSchoolsByPeerGroup(
  schools: SchoolInfo[],
  group: PeerGroupKey,
): SchoolInfo[] {
  switch (group) {
    case 'general':
      return schools.filter((s) => s.schoolType.includes('一般'));
    case 'public_general':
      return schools.filter((s) => s.schoolType.includes('一般') && s.ownership.includes('公'));
    case 'central_public_general':
      return schools.filter(
        (s) => s.schoolType.includes('一般') && s.ownership.includes('公') && s.region.includes('中'),
      );
    case 'private_general':
      return schools.filter(
        (s) => s.schoolType.includes('一般') && s.ownership.includes('私'),
      );
    case 'central_general':
      return schools.filter(
        (s) => s.schoolType.includes('一般') && s.region.includes('中'),
      );
    case 'central_private_general':
      return schools.filter(
        (s) =>
          s.schoolType.includes('一般') &&
          s.ownership.includes('私') &&
          s.region.includes('中'),
      );
    case 'all_public':
      return schools.filter((s) => s.ownership.includes('公'));
    case 'all_private':
      return schools.filter((s) => s.ownership.includes('私'));
    case 'all':
    default:
      return schools;
  }
}

export function isNumericColumn(col: CatalogColumn): boolean {
  return col.type === '整數' || col.type === '小數' || col.type === 'number';
}

export function isRateColumn(col: CatalogColumn): boolean {
  const unit = (col.unit || '').trim();
  const name = (col.name || '').trim();
  if (unit.includes('%') || unit.includes('％') || unit.includes('比率')) return true;
  if (/率|比|比例|佔比|占比|平均|倍|指數/.test(name)) return true;
  if (col.type === '小數' && !/元|萬元|千元|億元|人|件|筆|坪|公頃/.test(unit)) {
    return true;
  }
  return false;
}

export function isNonMetricColumn(colName: string, timeCol: string): boolean {
  const n = colName.trim();
  if (!n) return true;
  if (n === timeCol) return true;
  if (
    /^(學年度|年度|學期|學校統計處代碼|學校代碼|學校名稱|設立別|學校類別|縣市|區域|統計層級|備註|序號|系所代碼|學院代碼)$/.test(
      n,
    )
  ) {
    return true;
  }
  return false;
}

export function getMetricColumns(table: CatalogTable): CatalogColumn[] {
  return table.columns.filter(
    (c) => isNumericColumn(c) && !isNonMetricColumn(c.name, table.time_col),
  );
}

export function pickDefaultMetricColumn(
  table: CatalogTable,
  metricCols: CatalogColumn[],
): CatalogColumn | null {
  if (metricCols.length === 0) return null;
  const title = table.cleanTitle;

  // If title mentions 率/比例/比率, prioritize matching rate column (e.g. 全校新生註冊率(%))
  if (/率|比率|比例|平均/.test(title)) {
    const rateMatch = metricCols.find((c) => isRateColumn(c) && /註冊率|比率|比例|平均/.test(c.name));
    if (rateMatch) return rateMatch;
    const anyRate = metricCols.find((c) => isRateColumn(c));
    if (anyRate) return anyRate;
  }

  // Otherwise prefer summary/total count column (e.g. 小計, 合計, 總計)
  const totalMatch = metricCols.find((c) => /小計|合計|總計|總數|總人數|總金額/.test(c.name));
  if (totalMatch) return totalMatch;

  return metricCols[0];
}

export function getBreakdownTextColumns(table: CatalogTable): CatalogColumn[] {
  return table.columns.filter((c) => {
    if (isNumericColumn(c)) return false;
    const n = c.name.trim();
    if (
      /^(學年度|年度|學期|學校統計處代碼|學校代碼|學校名稱|設立別|學校類別|縣市|區域|統計層級|備註|序號|系所代碼|系所名稱|科系名稱|系所|學院代碼)$/.test(
        n,
      )
    ) {
      return false;
    }
    if (c.values && c.values.length >= 2 && c.values.length <= 20) {
      return true;
    }
    return /(學制|班別|性別|身分別|身分|類別|項目|管道|來源|學位|日夜間|國別|洲別)/.test(n);
  });
}

export function getCompositionNumericSubColumns(
  table: CatalogTable,
): { col: CatalogColumn; label: string }[] {
  const countCols = getMetricColumns(table).filter(
    (c) => !isRateColumn(c) && !/(總計|合計|小計)$/.test(c.name.trim()),
  );

  // 1. Group columns sharing a common "prefix-" (e.g. 休學原因-因傷病, 承接計畫經費-政府部門資助)
  const byPrefix = new Map<string, { col: CatalogColumn; label: string }[]>();
  for (const c of countCols) {
    const dashIdx = c.name.indexOf('-');
    if (dashIdx > 0) {
      const prefix = c.name.slice(0, dashIdx);
      const suffix = c.name.slice(dashIdx + 1).trim();
      if (!suffix || /^(總計|合計|小計)/.test(suffix)) continue;
      const list = byPrefix.get(prefix) || [];
      list.push({ col: c, label: suffix });
      byPrefix.set(prefix, list);
    }
  }
  let bestGroup: { col: CatalogColumn; label: string }[] = [];
  for (const list of byPrefix.values()) {
    if (list.length >= 2 && list.length > bestGroup.length) {
      bestGroup = list;
    }
  }
  if (bestGroup.length >= 2) return bestGroup;

  // 2. Pair of 男 / 女 columns sharing the same stem
  const male = countCols.find((c) => /男$/.test(c.name.trim()));
  const female = countCols.find((c) => /女$/.test(c.name.trim()));
  if (male && female) {
    const stemM = male.name.trim().slice(0, -1);
    const stemF = female.name.trim().slice(0, -1);
    if (stemM === stemF) {
      return [
        { col: male, label: '男' },
        { col: female, label: '女' },
      ];
    }
  }

  return [];
}

export function formatMetricValue(
  value: number | null | undefined,
  col?: CatalogColumn,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const unit = col?.unit ? col.unit.trim() : '';
  const isRate = col ? isRateColumn(col) : false;
  const isDecimal = col?.type === '小數' || isRate || !Number.isInteger(value);

  const formattedNum = isDecimal
    ? value.toLocaleString('zh-TW', {
        minimumFractionDigits: unit.includes('%') || isRate ? 2 : 1,
        maximumFractionDigits: 2,
      })
    : Math.round(value).toLocaleString('zh-TW');

  if (!unit) return formattedNum;
  if (unit === '%' || unit === '％') return `${formattedNum}%`;
  return `${formattedNum} ${unit}`;
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export function computePearsonR(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 3) return null;
  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den === 0) return null;
  return num / den;
}
