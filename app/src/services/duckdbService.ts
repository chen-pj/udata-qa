import * as duckdb from '@duckdb/duckdb-wasm';
import type {
  ExtraFilter,
  CatalogColumn,
  CatalogTable,
  CompositionSlice,
  RawDataResult,
  SchoolInfo,
  SchoolMetricRow,
  TrendPoint,
} from '../types';
import {
  computeMedian,
  getBreakdownTextColumns,
  getCompositionNumericSubColumns,
  isRateColumn,
  TUNGHAI_CODE,
  DATA_BASE_URL,
} from '../utils/catalogUtils';

/** 放進 ExtraFilter.col 的特殊值：表示「取消勾選的學校＋系所」 */
export const EXCLUDE_KEY = '__exclude';

interface TableSchemaMeta {
  sqlTableName: string;
  columns: string[];
  schoolCodeCol: string | null;
  schoolNameCol: string | null;
  timeCol: string | null;
  deptCol: string | null;
}

class DuckDBEngine {
  private db: duckdb.AsyncDuckDB | null = null;
  private conn: duckdb.AsyncDuckDBConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private loadedTables = new Map<string, TableSchemaMeta>();
  private loadingPromises = new Map<string, Promise<TableSchemaMeta>>();
  private localFiles = new Map<string, File>();

  public setLocalFiles(files: FileList | File[]) {
    this.localFiles.clear();
    for (const file of Array.from(files)) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const norm = rel.replace(/\\/g, '/');
      this.localFiles.set(norm, file);
      // Also index by basename and relative subpath after /data/
      this.localFiles.set(file.name, file);
      const dataIdx = norm.indexOf('/data/');
      if (dataIdx !== -1) {
        this.localFiles.set(norm.slice(dataIdx + 1), file);
      }
      if (norm.startsWith('data/')) {
        this.localFiles.set(norm, file);
      }
    }
  }

  public getLocalFile(path: string): File | undefined {
    const clean = path.replace(/^\.?\//, '');
    if (this.localFiles.has(clean)) return this.localFiles.get(clean);
    const base = clean.split('/').pop() || clean;
    if (this.localFiles.has(base)) return this.localFiles.get(base);
    for (const [key, f] of this.localFiles.entries()) {
      if (key.endsWith(`/${clean}`) || key === clean) return f;
    }
    return undefined;
  }

  /** 系所：用核心字模糊比對（例：社會工作學系 → %社會工作%）；額外篩選：學制、日間/進修等 */
  private applyCommonFilters(where: string[], meta: TableSchemaMeta, department?: string, extra?: ExtraFilter[]) {
    if (department && meta.deptCol) {
      // 常用簡稱 → 系名可能的寫法（用 | 分隔，任一符合即可）
      const ABBR: Record<string, string> = {
        環工: '環境工程|環境科學與工程|環境及工程|環境與工程', 資工: '資訊工程', 資管: '資訊管理', 企管: '企業管理', 社工: '社會工作',
        化工: '化學工程|化工', 工工: '工業工程', 財金: '財務金融', 國貿: '國際經營|國際貿易', 中文: '中國文學|中文', 外文: '外國語文|外文',
        生科: '生命科學', 應物: '應用物理', 應數: '應用數學', 機械: '機械工程|機械與', 土木: '土木工程|土木與', 電機: '電機工程|電機',
      };
      const raw = department.trim();
      const base = raw.replace(/(學士學位學程|學位學程|學程|學系|研究所|系)$/, '') || raw;
      const pats = (ABBR[base] || base).split('|').filter(Boolean);
      const dc = `TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR))`;
      // 4 個字以上的寫法夠明確，出現在系名任何位置都算；
      // 短關鍵字（例「化學」）要出現在系名開頭或「與、及、暨、、、應用」之後，避免「日本語言文化學系」被當成化學系
      const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // 4 字以上：前兩字要相連，其餘每個字之間最多隔 4 個字（輸入「環境工程學系」也找得到「環境科學與工程學系」）
      const fuzzy = (p: string) => {
        const cs = [...p];
        return esc(cs.slice(0, 2).join('')) + cs.slice(2).map((c) => '.{0,4}' + esc(c)).join('');
      };
      const cond = (p: string) =>
        p.length >= 4
          ? `regexp_matches(${dc}, ${this.quoteLiteral(fuzzy(p))})`
          : `regexp_matches(${dc}, ${this.quoteLiteral('(^|與|及|暨|、|應用|\\()' + esc(p))})`;
      where.push('(' + pats.map(cond).join(' OR ') + ')');
    }
    for (const f of extra || []) {
      if (f.col === EXCLUDE_KEY) {
        // 使用者取消勾選的「學校＋系所」；value 是 JSON 陣列，每項為 學校代碼 + \u0001 + 系所名稱
        if (meta.schoolCodeCol && meta.deptCol && f.value) {
          const keys: string[] = JSON.parse(f.value);
          if (keys.length)
            where.push(`(TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) || chr(1) || TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR))) NOT IN (${keys.map((k) => this.quoteLiteral(k)).join(',')})`);
        }
        continue;
      }
      if (meta.columns.includes(f.col) && f.value) where.push(`CAST(${this.quoteId(f.col)} AS VARCHAR) = ${this.quoteLiteral(f.value)}`);
    }
  }

  /** 統計分析用：學校 × 學年度的面板資料（比率欄位取平均、其餘取加總），只含指定學校 */
  public async queryPanel(params: {
    table: CatalogTable; cols: CatalogColumn[]; codes: string[];
  }): Promise<{ c: string; y: number; v: Record<string, number | null> }[]> {
    const { table, cols, codes } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol || !meta.timeCol || cols.length === 0 || codes.length === 0) return [];
    const sCode = this.quoteId(meta.schoolCodeCol);
    const tCol = this.quoteId(meta.timeCol);
    const sel = cols
      .map((c, i) => `${isRateColumn(c) ? 'AVG' : 'SUM'}(TRY_CAST(REPLACE(CAST(${this.quoteId(c.name)} AS VARCHAR), ',', '') AS DOUBLE)) AS m${i}`)
      .join(', ');
    const sql = `SELECT TRIM(CAST(${sCode} AS VARCHAR)) AS code, TRY_CAST(REGEXP_REPLACE(CAST(${tCol} AS VARCHAR), '[^0-9]', '', 'g') AS INTEGER) AS yr, ${sel}
      FROM "${meta.sqlTableName}"
      WHERE TRIM(CAST(${sCode} AS VARCHAR)) IN (${codes.map((c) => this.quoteLiteral(c)).join(',')}) AND ${tCol} IS NOT NULL
      GROUP BY 1, 2 HAVING yr IS NOT NULL`;
    return this.toRecords(await conn.query(sql)).map((r) => ({
      c: String(r.code),
      y: Number(r.yr),
      v: Object.fromEntries(cols.map((c, i) => [c.name, r[`m${i}`] == null ? null : Number(r[`m${i}`])])),
    }));
  }

  /** 目前系名關鍵字比對到的「學校＋系所」清單（最新一年），讓使用者自己勾選要比較哪些 */
  public async queryDeptMatches(params: {
    table: CatalogTable; department: string; extra?: ExtraFilter[];
  }): Promise<{ code: string; school: string; dept: string }[]> {
    const { table, department, extra } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol || !meta.deptCol || !meta.schoolNameCol) return [];
    const where: string[] = [];
    this.applyCommonFilters(where, meta, department, (extra || []).filter((f) => f.col !== EXCLUDE_KEY));
    if (meta.timeCol) {
      const t = `CAST(${this.quoteId(meta.timeCol)} AS VARCHAR)`;
      where.push(`${t} = (SELECT MAX(${t}) FROM "${meta.sqlTableName}")`);
    }
    const res = await conn.query(`SELECT DISTINCT TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) AS code,
        TRIM(CAST(${this.quoteId(meta.schoolNameCol)} AS VARCHAR)) AS school, TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR)) AS dept
      FROM "${meta.sqlTableName}" ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY 1, 3`);
    return this.toRecords(res).map((r) => ({ code: String(r.code), school: String(r.school), dept: String(r.dept) }));
  }

  /** 系所層級沒選系所時：焦點學校自己各系的數值 */
  public async queryDeptRanking(params: {
    table: CatalogTable; year: string | number; metricCol: CatalogColumn; focusSchoolCode: string; extra?: ExtraFilter[];
  }): Promise<SchoolMetricRow[]> {
    const { table, year, metricCol, focusSchoolCode, extra } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol || !meta.deptCol) return [];
    const agg = isRateColumn(metricCol) ? 'AVG' : 'SUM';
    const where: string[] = [`TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) = ${this.quoteLiteral(focusSchoolCode)}`];
    if (meta.timeCol && year !== '') where.push(`CAST(${this.quoteId(meta.timeCol)} AS VARCHAR) = ${this.quoteLiteral(year)}`);
    this.applyCommonFilters(where, meta, undefined, extra);
    const res = await conn.query(`SELECT TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR)) AS dept,
        ${agg}(TRY_CAST(REPLACE(CAST(${this.quoteId(metricCol.name)} AS VARCHAR), ',', '') AS DOUBLE)) AS v
      FROM "${meta.sqlTableName}" WHERE ${where.join(' AND ')} GROUP BY 1 HAVING v IS NOT NULL ORDER BY v DESC`);
    return this.toRecords(res).map((r) => ({
      schoolCode: 'dept:' + String(r.dept), schoolName: String(r.dept), ownership: '', schoolType: '', city: '', region: '',
      value: Number(r.v), isTunghai: false, isFocus: false, rowCount: 1,
    }));
  }

  /** 給 AI 問答用：載入指定報表、以報表 id 建立同名 view，並建立 schools 學校基本資料表 */
  public async prepareForAI(tables: CatalogTable[], schools: SchoolInfo[]): Promise<void> {
    const conn = await this.ensureInitialized();
    for (const t of tables) {
      const meta = await this.ensureTableLoaded(t);
      await conn.query(`CREATE OR REPLACE VIEW "${t.id}" AS SELECT * FROM "${meta.sqlTableName}"`);
    }
    if (!this.schoolsReady && schools.length) {
      const v = (x: string) => (x ? `'${String(x).replace(/'/g, "''")}'` : 'NULL');
      await conn.query(`CREATE OR REPLACE TABLE schools AS SELECT * FROM (VALUES ${schools
        .map((s) => `(${v(s.code)},${v(s.name)},${v(s.ownership)},${v(s.schoolType)},${v(s.city)},${v(s.region)})`)
        .join(',')}) t("學校統計處代碼","學校名稱","設立別","學校類別","縣市","區域")`);
      this.schoolsReady = true;
    }
  }
  private schoolsReady = false;

  public clearCache() {
    this.loadedTables.clear();
    this.loadingPromises.clear();
  }

  private async ensureInitialized(): Promise<duckdb.AsyncDuckDBConnection> {
    if (this.conn) return this.conn;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const bundles = duckdb.getJsDelivrBundles();
        const bundle = await duckdb.selectBundle(bundles);
        if (!bundle.mainWorker) {
          throw new Error('無法取得 DuckDB-WASM Worker 檔案位址');
        }
        const workerBlob = new Blob([`importScripts("${bundle.mainWorker}");`], {
          type: 'text/javascript',
        });
        const workerUrl = URL.createObjectURL(workerBlob);
        const worker = new Worker(workerUrl);
        const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
        const db = new duckdb.AsyncDuckDB(logger, worker);
        await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
        URL.revokeObjectURL(workerUrl);
        this.db = db;
        this.conn = await db.connect();
      })();
    }
    await this.initPromise;
    if (!this.conn) throw new Error('DuckDB 初始化失敗');
    return this.conn;
  }

  private async decompressArrowGz(buffer: ArrayBuffer): Promise<Uint8Array> {
    const raw = new Uint8Array(buffer);
    // Check gzip magic bytes (0x1f, 0x8b) before calling DecompressionStream
    if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('目前瀏覽器不支援 DecompressionStream("gzip")');
      }
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
      const decompressed = await new Response(stream).arrayBuffer();
      return new Uint8Array(decompressed);
    }
    return raw;
  }

  public async ensureTableLoaded(table: CatalogTable): Promise<TableSchemaMeta> {
    const existing = this.loadedTables.get(table.id);
    if (existing) return existing;

    const inFlight = this.loadingPromises.get(table.id);
    if (inFlight) return inFlight;

    const promise = (async () => {
      const conn = await this.ensureInitialized();
      const relPath = `data/tables/${table.id}.arrow.gz`;
      const localFile = this.getLocalFile(relPath);

      let buffer: ArrayBuffer;
      if (localFile) {
        buffer = await localFile.arrayBuffer();
      } else {
        const remoteUrl = `${DATA_BASE_URL}/tables/${table.id}.arrow.gz`;
        const res = await fetch(remoteUrl);
        if (!res.ok) {
          throw new Error(`無法載入報表資料檔 (${table.id}.arrow.gz, HTTP ${res.status})`);
        }
        buffer = await res.arrayBuffer();
      }

      const ipcBytes = await this.decompressArrowGz(buffer);
      const safeName = `t_${table.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;

      await conn.query(`DROP TABLE IF EXISTS "${safeName}"`);
      await conn.insertArrowFromIPCStream(ipcBytes, { name: safeName, create: true });

      const desc = await conn.query(`DESCRIBE "${safeName}"`);
      const cols: string[] = [];
      for (let i = 0; i < desc.numRows; i++) {
        const row = desc.get(i) as Record<string, unknown> | null;
        if (row && row.column_name) {
          cols.push(String(row.column_name));
        }
      }

      const findCol = (candidates: string[]): string | null => {
        for (const c of candidates) {
          const exact = cols.find((col) => col === c);
          if (exact) return exact;
        }
        for (const c of candidates) {
          const partial = cols.find((col) => col.includes(c));
          if (partial) return partial;
        }
        return null;
      };

      const meta: TableSchemaMeta = {
        sqlTableName: safeName,
        columns: cols,
        schoolCodeCol: findCol([
          '學校統計處代碼',
          '學校代碼',
          'school_code',
          'schoolCode',
        ]),
        schoolNameCol: findCol(['學校名稱', 'school_name', 'schoolName', '校名']),
        timeCol: findCol([table.time_col, '學年度', '年度', 'year', 'academic_year']),
        deptCol: findCol([
          '系所名稱',
          '系所',
          '科系名稱',
          '系所別',
          '系所班別',
          'department',
          'dept',
        ]),
      };

      this.loadedTables.set(table.id, meta);
      this.loadingPromises.delete(table.id);
      return meta;
    })().catch((err) => {
      this.loadingPromises.delete(table.id);
      throw err;
    });

    this.loadingPromises.set(table.id, promise);
    return promise;
  }

  private quoteId(col: string): string {
    return `"${col.replace(/"/g, '""')}"`;
  }

  private quoteLiteral(val: string | number): string {
    return `'${String(val).replace(/'/g, "''")}'`;
  }

  private toRecords(arrowTable: { numRows: number; get: (i: number) => unknown }): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < arrowTable.numRows; i++) {
      const row = arrowTable.get(i) as Record<string, unknown> | null;
      if (!row) continue;
      const obj: Record<string, unknown> = {};
      for (const k of Object.keys(row)) {
        const v = row[k];
        obj[k] = typeof v === 'bigint' ? Number(v) : v;
      }
      out.push(obj);
    }
    return out;
  }

  public async getTableYears(table: CatalogTable): Promise<(string | number)[]> {
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.timeCol) return table.years;
    const tCol = this.quoteId(meta.timeCol);
    const res = await conn.query(
      `SELECT DISTINCT CAST(${tCol} AS VARCHAR) AS y FROM "${meta.sqlTableName}" WHERE ${tCol} IS NOT NULL`,
    );
    const rows = this.toRecords(res);
    return rows
      .map((r) => String(r.y))
      .sort((a, b) => Number(b.replace(/[^\d]/g, '')) - Number(a.replace(/[^\d]/g, '')));
  }

  public async getDepartments(
    table: CatalogTable,
    year: string | number,
    schoolCode: string,
  ): Promise<string[]> {
    const meta = await this.ensureTableLoaded(table);
    if (!meta.deptCol) return [];
    const conn = await this.ensureInitialized();
    const dCol = this.quoteId(meta.deptCol);
    const where: string[] = [`${dCol} IS NOT NULL`, `TRIM(CAST(${dCol} AS VARCHAR)) <> ''`];
    if (meta.timeCol && year !== '') {
      where.push(`CAST(${this.quoteId(meta.timeCol)} AS VARCHAR) = ${this.quoteLiteral(year)}`);
    }
    if (meta.schoolCodeCol && schoolCode) {
      where.push(
        `TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) = ${this.quoteLiteral(schoolCode)}`,
      );
    }
    const sql = `SELECT DISTINCT TRIM(CAST(${dCol} AS VARCHAR)) AS dept FROM "${meta.sqlTableName}" WHERE ${where.join(' AND ')} ORDER BY dept`;
    const res = await conn.query(sql);
    return this.toRecords(res).map((r) => String(r.dept));
  }

  public async querySchoolComparison(params: {
    table: CatalogTable;
    year: string | number;
    metricCol: CatalogColumn;
    secondaryCol?: CatalogColumn | null;
    peerSchools: SchoolInfo[];
    focusSchoolCode: string;
    department?: string;
    extra?: ExtraFilter[];
  }): Promise<SchoolMetricRow[]> {
    const {
      table,
      year,
      metricCol,
      secondaryCol,
      peerSchools,
      focusSchoolCode,
      department,
      extra,
    } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol) return [];

    const sCode = this.quoteId(meta.schoolCodeCol);
    const mCol = this.quoteId(metricCol.name);
    const aggFn1 = isRateColumn(metricCol) ? 'AVG' : 'SUM';

    const selectParts = [
      `TRIM(CAST(${sCode} AS VARCHAR)) AS school_code`,
      `${aggFn1}(TRY_CAST(REPLACE(CAST(${mCol} AS VARCHAR), ',', '') AS DOUBLE)) AS val1`,
      `COUNT(*) AS row_cnt`,
    ];
    if (department && meta.deptCol) {
      // 跨校比較學系：每個系各自一列，不把同校不同系平均在一起
      selectParts.push(`TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR)) AS depts`);
    }

    if (secondaryCol) {
      const s2Col = this.quoteId(secondaryCol.name);
      const aggFn2 = isRateColumn(secondaryCol) ? 'AVG' : 'SUM';
      selectParts.push(
        `${aggFn2}(TRY_CAST(REPLACE(CAST(${s2Col} AS VARCHAR), ',', '') AS DOUBLE)) AS val2`,
      );
    }

    const whereParts: string[] = [`${sCode} IS NOT NULL`];
    if (meta.timeCol && year !== '') {
      whereParts.push(`CAST(${this.quoteId(meta.timeCol)} AS VARCHAR) = ${this.quoteLiteral(year)}`);
    }
    this.applyCommonFilters(whereParts, meta, department, extra);

    const sql = `
      SELECT ${selectParts.join(', ')}
      FROM "${meta.sqlTableName}"
      WHERE ${whereParts.join(' AND ')}
      GROUP BY TRIM(CAST(${sCode} AS VARCHAR))${department && meta.deptCol ? `, TRIM(CAST(${this.quoteId(meta.deptCol)} AS VARCHAR))` : ''}
      HAVING val1 IS NOT NULL
    `;

    const res = await conn.query(sql);
    const records = this.toRecords(res);
    const schoolMap = new Map<string, SchoolInfo>();
    for (const s of peerSchools) {
      schoolMap.set(s.code, s);
    }

    const rows: SchoolMetricRow[] = [];
    for (const r of records) {
      const code = String(r.school_code ?? '').trim();
      const info = schoolMap.get(code);
      if (!info) continue;
      const val = Number(r.val1);
      if (Number.isNaN(val)) continue;
      const val2 =
        secondaryCol && r.val2 !== null && r.val2 !== undefined && !Number.isNaN(Number(r.val2))
          ? Number(r.val2)
          : undefined;
      rows.push({
        schoolCode: code,
        schoolName: info.name,
        ownership: info.ownership,
        schoolType: info.schoolType,
        city: info.city,
        region: info.region,
        value: val,
        secondaryValue: val2,
        isTunghai: code === TUNGHAI_CODE,
        isFocus: code === focusSchoolCode,
        rowCount: Number(r.row_cnt ?? 1),
        deptNames: r.depts ? String(r.depts) : undefined,
      });
    }

    return rows.sort((a, b) => b.value - a.value);
  }

  public async queryTrendSeries(params: {
    table: CatalogTable;
    metricCol: CatalogColumn;
    peerSchools: SchoolInfo[];
    focusSchoolCode: string;
    department?: string;
    extra?: ExtraFilter[];
  }): Promise<TrendPoint[]> {
    const { table, metricCol, peerSchools, focusSchoolCode, department, extra } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol || !meta.timeCol) return [];

    const tCol = this.quoteId(meta.timeCol);
    const sCode = this.quoteId(meta.schoolCodeCol);
    const mCol = this.quoteId(metricCol.name);
    const aggFn = isRateColumn(metricCol) ? 'AVG' : 'SUM';

    const whereParts: string[] = [`${sCode} IS NOT NULL`, `${tCol} IS NOT NULL`];
    this.applyCommonFilters(whereParts, meta, department, extra);

    const sql = `
      SELECT
        CAST(${tCol} AS VARCHAR) AS yr,
        TRIM(CAST(${sCode} AS VARCHAR)) AS school_code,
        ${aggFn}(TRY_CAST(REPLACE(CAST(${mCol} AS VARCHAR), ',', '') AS DOUBLE)) AS val
      FROM "${meta.sqlTableName}"
      WHERE ${whereParts.join(' AND ')}
      GROUP BY CAST(${tCol} AS VARCHAR), TRIM(CAST(${sCode} AS VARCHAR))
      HAVING val IS NOT NULL
    `;

    const res = await conn.query(sql);
    const records = this.toRecords(res);
    const peerSet = new Set(peerSchools.map((s) => s.code));

    const byYear = new Map<string, { focus: number | null; peerVals: number[] }>();
    for (const r of records) {
      const yr = String(r.yr);
      const code = String(r.school_code ?? '').trim();
      const val = Number(r.val);
      if (Number.isNaN(val)) continue;
      if (!byYear.has(yr)) {
        byYear.set(yr, { focus: null, peerVals: [] });
      }
      const bucket = byYear.get(yr)!;
      if (code === focusSchoolCode) {
        bucket.focus = val;
      }
      if (peerSet.has(code)) {
        bucket.peerVals.push(val);
      }
    }

    const points: TrendPoint[] = Array.from(byYear.entries())
      .map(([yr, bucket]) => ({
        year: yr,
        yearNum: Number(yr.replace(/[^\d]/g, '')) || 0,
        focusValue: bucket.focus,
        peerMedian: computeMedian(bucket.peerVals),
        peerCount: bucket.peerVals.length,
      }))
      .sort((a, b) => a.yearNum - b.yearNum);

    return points;
  }

  /** 自選學校逐年數值：每校（有指定系所時為每校每系）一條序列 */
  public async queryPickedSeries(params: {
    table: CatalogTable;
    metricCol: CatalogColumn;
    codes: string[];
    department?: string;
    extra?: ExtraFilter[];
  }): Promise<{ years: string[]; series: { code: string; dept?: string; values: (number | null)[] }[] }> {
    const { table, metricCol, codes, department, extra } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol || !meta.timeCol || codes.length === 0) return { years: [], series: [] };
    const tCol = this.quoteId(meta.timeCol);
    const sCode = this.quoteId(meta.schoolCodeCol);
    const mCol = this.quoteId(metricCol.name);
    const aggFn = isRateColumn(metricCol) ? 'AVG' : 'SUM';
    const byDept = !!(department && meta.deptCol);
    const dExpr = byDept ? `TRIM(CAST(${this.quoteId(meta.deptCol!)} AS VARCHAR))` : `''`;
    const where: string[] = [
      `TRIM(CAST(${sCode} AS VARCHAR)) IN (${codes.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')})`,
      `${tCol} IS NOT NULL`,
    ];
    this.applyCommonFilters(where, meta, department, extra);
    const sql = `
      SELECT CAST(${tCol} AS VARCHAR) AS yr, TRIM(CAST(${sCode} AS VARCHAR)) AS code, ${dExpr} AS dept,
        ${aggFn}(TRY_CAST(REPLACE(CAST(${mCol} AS VARCHAR), ',', '') AS DOUBLE)) AS val
      FROM "${meta.sqlTableName}"
      WHERE ${where.join(' AND ')}
      GROUP BY 1, 2, 3
      HAVING val IS NOT NULL`;
    const recs = this.toRecords(await conn.query(sql));
    const yn = (y: string) => Number(y.replace(/[^\d]/g, '')) || 0;
    const years = [...new Set(recs.map((r) => String(r.yr)))].sort((a, b) => yn(a) - yn(b)).slice(-5);
    const map = new Map<string, { code: string; dept?: string; values: (number | null)[] }>();
    for (const r of recs) {
      const yi = years.indexOf(String(r.yr));
      if (yi < 0) continue;
      const code = String(r.code);
      const dept = byDept ? String(r.dept || '') : undefined;
      const key = `${code}|${dept ?? ''}`;
      if (!map.has(key)) map.set(key, { code, dept, values: years.map(() => null) });
      map.get(key)!.values[yi] = Number(r.val);
    }
    const order = (c: string) => codes.indexOf(c);
    const series = [...map.values()].sort((a, b) => order(a.code) - order(b.code) || (a.dept || '').localeCompare(b.dept || ''));
    return { years, series };
  }

  public async queryComposition(params: {
    table: CatalogTable;
    year: string | number;
    metricCol: CatalogColumn;
    focusSchoolCode: string;
    department?: string;
    extra?: ExtraFilter[];
  }): Promise<{ titleHint: string; slices: CompositionSlice[] }> {
    const { table, year, metricCol, focusSchoolCode, department, extra } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();
    if (!meta.schoolCodeCol) return { titleHint: '', slices: [] };

    const sCode = this.quoteId(meta.schoolCodeCol);
    const whereParts: string[] = [
      `TRIM(CAST(${sCode} AS VARCHAR)) = ${this.quoteLiteral(focusSchoolCode)}`,
    ];
    if (meta.timeCol && year !== '') {
      whereParts.push(`CAST(${this.quoteId(meta.timeCol)} AS VARCHAR) = ${this.quoteLiteral(year)}`);
    }
    this.applyCommonFilters(whereParts, meta, department, extra);

    // Strategy 1: Categorical breakdown column (e.g., 學制班別, 性別, 類別) when metricCol is a count column
    const breakdownCols = getBreakdownTextColumns(table).filter((c) =>
      meta.columns.includes(c.name),
    );
    if (breakdownCols.length > 0 && !isRateColumn(metricCol)) {
      const bCol = this.quoteId(breakdownCols[0].name);
      const mCol = this.quoteId(metricCol.name);
      const sql = `
        SELECT
          COALESCE(NULLIF(TRIM(CAST(${bCol} AS VARCHAR)), ''), '未分類') AS label,
          SUM(TRY_CAST(REPLACE(CAST(${mCol} AS VARCHAR), ',', '') AS DOUBLE)) AS total
        FROM "${meta.sqlTableName}"
        WHERE ${whereParts.join(' AND ')}
        GROUP BY label
        HAVING total > 0
        ORDER BY total DESC
      `;
      const res = await conn.query(sql);
      const recs = this.toRecords(res);
      if (recs.length >= 2) {
        const sum = recs.reduce((acc, r) => acc + Number(r.total || 0), 0);
        return {
          titleHint: breakdownCols[0].name,
          slices: recs.map((r) => {
            const val = Number(r.total || 0);
            return {
              label: String(r.label),
              value: val,
              percentage: sum > 0 ? (val / sum) * 100 : 0,
            };
          }),
        };
      }
    }

    // Strategy 2: True part-of-whole numeric sub-columns (e.g., 休學原因各項、經費資助來源、男女生)
    const subCols = getCompositionNumericSubColumns(table).filter((s) =>
      meta.columns.includes(s.col.name),
    );
    if (subCols.length >= 2) {
      const selectExprs = subCols.map(
        (s, idx) =>
          `SUM(TRY_CAST(REPLACE(CAST(${this.quoteId(s.col.name)} AS VARCHAR), ',', '') AS DOUBLE)) AS c_${idx}`,
      );
      const sql = `
        SELECT ${selectExprs.join(', ')}
        FROM "${meta.sqlTableName}"
        WHERE ${whereParts.join(' AND ')}
      `;
      const res = await conn.query(sql);
      const recs = this.toRecords(res);
      if (recs.length > 0) {
        const row = recs[0];
        const rawSlices = subCols
          .map((s, idx) => ({
            label: s.label,
            value: Number(row[`c_${idx}`] ?? 0),
          }))
          .filter((s) => !Number.isNaN(s.value) && s.value > 0)
          .sort((a, b) => b.value - a.value);

        if (rawSlices.length >= 2) {
          const sum = rawSlices.reduce((acc, s) => acc + s.value, 0);
          return {
            titleHint: '細項組成',
            slices: rawSlices.map((s) => ({
              ...s,
              percentage: sum > 0 ? (s.value / sum) * 100 : 0,
            })),
          };
        }
      }
    }

    return { titleHint: '', slices: [] };
  }

  public async queryRawTableRows(params: {
    table: CatalogTable;
    year: string | number;
    peerSchools: SchoolInfo[];
    focusSchoolCode?: string;
    department?: string;
    extra?: ExtraFilter[];
    onlyFocusSchool?: boolean;
    limit?: number;
  }): Promise<RawDataResult> {
    const {
      table,
      year,
      peerSchools,
      focusSchoolCode,
      department,
      extra,
      onlyFocusSchool = false,
      limit = 500,
    } = params;
    const meta = await this.ensureTableLoaded(table);
    const conn = await this.ensureInitialized();

    const whereParts: string[] = [];
    if (meta.timeCol && year !== '') {
      whereParts.push(`CAST(${this.quoteId(meta.timeCol)} AS VARCHAR) = ${this.quoteLiteral(year)}`);
    }
    if (onlyFocusSchool && focusSchoolCode && meta.schoolCodeCol) {
      whereParts.push(
        `TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) = ${this.quoteLiteral(focusSchoolCode)}`,
      );
    } else if (meta.schoolCodeCol && peerSchools.length > 0) {
      const codeList = peerSchools.map((s) => this.quoteLiteral(s.code)).join(', ');
      whereParts.push(`TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) IN (${codeList})`);
    }
    this.applyCommonFilters(whereParts, meta, department, extra);

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const orderSql =
      meta.schoolCodeCol && focusSchoolCode
        ? `ORDER BY CASE WHEN TRIM(CAST(${this.quoteId(meta.schoolCodeCol)} AS VARCHAR)) = ${this.quoteLiteral(focusSchoolCode)} THEN 0 ELSE 1 END`
        : '';

    const sql = `SELECT * FROM "${meta.sqlTableName}" ${whereSql} ${orderSql} LIMIT ${limit}`;
    const res = await conn.query(sql);
    return {
      columns: meta.columns,
      rows: this.toRecords(res),
    };
  }

  public async runReadOnlyQuery(sql: string): Promise<RawDataResult> {
    const trimmed = sql.trim();
    if (!/^(SELECT|WITH)\b/i.test(trimmed)) {
      throw new Error('僅允許執行 SELECT 或 WITH 唯讀查詢');
    }
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|COPY|PRAGMA)\b/i.test(trimmed)) {
      throw new Error('偵測到不允許的 SQL 指令');
    }
    const conn = await this.ensureInitialized();
    const res = await conn.query(trimmed);
    const rows = this.toRecords(res);
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    return { columns, rows };
  }

  public getSqlTableName(tableId: string): string {
    return this.loadedTables.get(tableId)?.sqlTableName || `t_${tableId.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  }
}

export const duckdbEngine = new DuckDBEngine();
