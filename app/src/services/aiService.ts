/**
 * AI 問答：串接學校 LLM API（OpenAI 相容格式，api.ithu.tw）。
 * 流程：在瀏覽器先篩出相關報表 → AI 挑表 → AI 寫 SQL → 在瀏覽器執行（出錯或 0 筆時請 AI 修正）→ AI 依結果說明。
 * 金鑰只存在使用者自己的瀏覽器。
 */
import type { CatalogTable, SchoolInfo } from '../types';
import { TUNGHAI_CODE } from '../utils/catalogUtils';

export const AI_API = 'https://api.ithu.tw/v1';
const PREFERRED_MODELS = ['vibe'];
export const MAX_ROWS = 500;
export const MAX_ROWS_STAT = 4000;
/** 問題是否需要統計檢定／回歸等計算（這類問題會交給 Python） */
export const isStatQuestion = (q: string) =>
  /相關|回歸|迴歸|顯著|檢定|有沒有差|是否有差|有差異|差異分析|趨勢分析|影響|預測|ANOVA|t ?檢定|標準差|標準化|解釋力|關聯|是否上升|是否下降|變異|信賴區間|p ?值|效果量|顯著性/i.test(q);

export interface ChartSpec {
  type?: 'bar' | 'hbar' | 'line' | 'scatter' | 'none';
  x?: string;
  y?: string[] | string;
  series?: string;
}
export interface Plan {
  sql: string;
  py?: { code: string; out: string };
  title?: string;
  chart?: ChartSpec;
  notes?: string;
  raw?: string;
  tables: string[];
}
export interface ViewContext {
  id: string;
  name: string;
  level: string;
  year: string | number;
  peer: string;
}

/* ------------------------------------------------------------ 金鑰 */
const KEY_STORE = 'udataKey';
export const keyStore = {
  get(): string | null {
    try {
      return sessionStorage.getItem(KEY_STORE) ?? localStorage.getItem(KEY_STORE);
    } catch {
      return null;
    }
  },
  set(k: string, persist: boolean) {
    try {
      sessionStorage.setItem(KEY_STORE, k);
      if (persist) localStorage.setItem(KEY_STORE, k);
      else localStorage.removeItem(KEY_STORE);
    } catch {
      /* 瀏覽器不允許儲存時，只在這次使用 */
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(KEY_STORE);
      localStorage.removeItem(KEY_STORE);
    } catch {
      /* ignore */
    }
  },
};

export interface EncryptedKey {
  salt: string;
  iv: string;
  ct: string;
  iter: number;
}
const b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** 用團隊密碼解開 data/ai_key.enc.json（PBKDF2-SHA256 + AES-GCM，與 tools/encrypt_key.py 相同格式） */
export async function decryptKey(enc: EncryptedKey, pw: string): Promise<string> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64d(enc.salt), iterations: enc.iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(enc.iv) }, key, b64d(enc.ct));
  return new TextDecoder().decode(pt);
}

const b64e = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
/** 在瀏覽器內把金鑰用團隊密碼加密（格式與 tools/encrypt_key.py、decryptKey 相同）；金鑰與密碼都不會傳到任何地方 */
export async function encryptKey(apiKey: string, pw: string): Promise<EncryptedKey> {
  const iter = 600000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(apiKey));
  return { salt: b64e(salt), iv: b64e(iv), ct: b64e(ct), iter };
}

export async function listModels(apiKey: string): Promise<{ ids: string[]; preferred: string }> {
  const res = await fetch(`${AI_API}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new Error(res.status === 401 ? '金鑰無效或已過期' : `學校 AI 服務回應 ${res.status}`);
  const ids: string[] = ((await res.json()).data || []).map((m: { id: string }) => m.id).sort();
  return { ids, preferred: PREFERRED_MODELS.find((m) => ids.includes(m)) || ids[0] || '' };
}

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };
async function chat(apiKey: string, model: string, messages: Msg[], temperature = 0): Promise<string> {
  const res = await fetch(`${AI_API}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, temperature, stream: false }),
  });
  const t = await res.text();
  if (!res.ok) {
    if (res.status === 401) throw new Error('金鑰無效或已過期，請重新設定');
    if (res.status === 429) throw new Error('學校 AI 服務使用量已達上限，請稍後再試');
    throw new Error(`學校 AI 服務錯誤（${res.status}）`);
  }
  const content: string = JSON.parse(t).choices?.[0]?.message?.content || '';
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** 寬鬆解析 AI 回覆裡的 JSON：容許 ```json 包裝、字串裡的換行、最後多一個逗號 */
export function parseJSON(text: string): Record<string, unknown> | null {
  const m = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  let s = m ? m[1] : text;
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  s = s.slice(a, b + 1);
  try {
    return JSON.parse(s);
  } catch {
    /* 修正後再試 */
  }
  let out = '';
  let inStr = false;
  let esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = false;
        out += ch;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') continue;
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  out = out.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ 問題前處理（不靠 AI） */
const norm = (s: string) => s.replace(/台/g, '臺').replace(/\s+/g, '');
const SCHOOL_ABBR: Record<string, string> = {
  臺大: '國立臺灣大學', 政大: '政治大學', 清大: '清華大學', 交大: '陽明交通大學', 陽明交大: '陽明交通大學', 成大: '成功大學',
  師大: '臺灣師範大學', 臺師大: '臺灣師範大學', 興大: '中興大學', 中興: '中興大學', 中央: '中央大學', 中正: '中正大學', 中山: '中山大學',
  輔大: '輔仁大學', 文大: '中國文化大學', 文化: '中國文化大學', 北大: '臺北大學', 高醫: '高雄醫學大學', 中國醫: '中國醫藥大學', 北醫: '臺北醫學大學',
  暨大: '暨南國際大學', 彰師: '彰化師範大學', 東華: '東華大學', 嘉大: '嘉義大學', 高師: '高雄師範大學', 海大: '臺灣海洋大學', 臺科大: '臺灣科技大學',
  北科: '臺北科技大學', 雲科: '雲林科技大學', 本校: '東海大學', 我們學校: '東海大學', 我校: '東海大學',
};
const schoolCore = (n: string) =>
  n.replace(/^.*法人/, '').replace(/^(國立|市立|臺北市立|高雄市立)/, '').replace(/(科技大學|大學|學院)$/, '');
export function findSchools(q: string, schools: SchoolInfo[]): SchoolInfo[] {
  const Q = norm(q);
  const hits = new Map<string, SchoolInfo>();
  for (const [ab, full] of Object.entries(SCHOOL_ABBR))
    if (Q.includes(ab)) schools.filter((s) => s.name.includes(full)).forEach((s) => hits.set(s.code, s));
  const cand = schools.map((s) => ({ s, core: schoolCore(s.name) })).filter((x) => x.core.length >= 2 && Q.includes(x.core));
  for (const x of cand)
    if (!cand.some((y) => y !== x && y.core.length > x.core.length && y.core.includes(x.core))) hits.set(x.s.code, x.s);
  return [...hits.values()];
}

const SYNONYMS: [RegExp, string][] = [
  [/學生數|學生人數|多少學生|人數/, '在學學生'], [/老師|師資/, '教師'], [/外籍生|國際生/, '外國學生'], [/陸生/, '大陸地區'],
  [/延畢/, '延長修業'], [/交換/, '出國進修交流'], [/學費/, '學雜費'], [/宿舍|住宿/, '宿舍住宿'], [/經費|計畫/, '研究計畫經費'],
  [/新生|招生/, '註冊率'], [/離校|流失/, '退學休學'], [/兼任/, '兼任教師'], [/專任/, '專任教師'], [/畢業/, '畢業生'],
];
function candidateTables(q: string, tables: CatalogTable[], view: ViewContext | null, n = 15): string[] {
  let Q = norm(q);
  for (const [re, add] of SYNONYMS) if (re.test(Q)) Q += add;
  const grams = new Set<string>();
  for (let i = 0; i + 2 <= Q.length; i++) {
    const g = Q.slice(i, i + 2);
    if (/^[一-鿿]{2}$/.test(g) && !/大學|學校|東海|比較|各校|多少|哪些|最新|學年|年度/.test(g)) grams.add(g);
  }
  const wantDept = /系|所|學程/.test(Q) && !/全校/.test(Q);
  const base = tables
    .map((t) => {
      const cols = t.columns.map((c) => c.name).join('、');
      let s = 0;
      for (const g of grams) {
        if (t.title.includes(g)) s += 3;
        else if (cols.includes(g)) s += 1;
      }
      if (wantDept && t.level === '系所') s += 2;
      if (!wantDept && t.level === '校') s += 1;
      return { id: t.id, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.id);
  return view && !base.includes(view.id) ? [view.id, ...base.slice(0, n - 1)] : base;
}

const COMMON = /^(設立別|學校類別|學校統計處代碼|學校名稱|學年度|年度|系所代碼|系所名稱)$/;
function tableLine(t: CatalogTable, withCols: boolean): string {
  if (!withCols) return `${t.id} | ${t.title}`;
  const yrs = t.years.length ? `${t.time_col} ${t.years[0]}~${t.years[t.years.length - 1]}` : '無年度';
  const cols = t.columns.map((c) => c.name).filter((n) => !COMMON.test(n)).slice(0, 30).join('、');
  return `${t.id} | ${t.title} | 層級:${t.level} | ${yrs} | 欄位:${cols}`;
}
function schemaOf(ids: string[], byId: Map<string, CatalogTable>): string {
  return ids
    .map((id) => {
      const t = byId.get(id)!;
      const cols = t.columns
        .map((c) => {
          let s = `  "${c.name}" ${c.type}`;
          if (c.orig && c.orig !== c.name) s += `（原欄名：${c.orig}）`;
          if (c.unit) s += `（單位 ${c.unit}）`;
          if (c.values) s += ` 可能的值：${c.values.slice(0, 40).join(' | ')}`;
          else if (c.examples) s += ` 共 ${c.n_distinct ?? '多'} 種，例：${c.examples.join(' | ')}`;
          return s;
        })
        .join('\n');
      const grain = [
        '學校名稱',
        t.level === '系所' ? '系所名稱' : null,
        ...t.columns.filter((c) => c.type === '文字' && c.values && !/設立別|學校類別/.test(c.name)).map((c) => c.name),
      ].filter(Boolean);
      return `表 ${id}：${t.title}
  年度：${t.time_col ? `${t.time_col} ${t.years.join(',')}` : '無'}；每一列代表：每個${t.time_col || ''}×${grain.join('×')}${t.rows ? `，共 ${t.rows} 列` : ''}
${cols}`;
    })
    .join('\n\n');
}

const RULES = `規則：
- 使用 DuckDB SQL。表名用英文表名；欄名一律照抄並加雙引號，例如 "學校名稱"。只能寫一句 SELECT（可用 WITH）。
- 「本校」「我們學校」指東海大學（"學校統計處代碼" = '${TUNGHAI_CODE}'）。學校優先用 "學校統計處代碼" 篩選；不知道代碼時才用 "學校名稱" LIKE '%關鍵字%'。
- 學系用 "系所名稱" LIKE '%關鍵字%'，關鍵字取最核心的 2～4 個字（例：社會工作學系 → '%社會工作%'），因為各校系名寫法不同。跨校比較同一學系時，結果要同時列出 "學校名稱" 與 "系所名稱"。
- 文字欄的值要用「可能的值」裡列出的寫法，不要自己創造。
- 沒指定年度時用該表最新年度；問趨勢、歷年、近幾年時列出所有或最近幾個年度。
- 跨校比較、排名預設只比 "學校類別" = '一般大學'，除非使用者指定技專或全部；使用者說公立／私立時用 "設立別"。
- 一列不一定是一個學校：依「每一列代表」說明，必要時用 SUM 加總性別、學制、學期等拆分欄；比率欄不能加總，要用原值或用人數重新計算。學制沒指定時，比率類預設用日間學士班，並在 notes 說明。
- 比率欄位依欄位說明的單位呈現，不要再乘 100。自己算比率時分母用 NULLIF(...,0)，ROUND 到小數 2 位。
- 排名用 RANK() OVER (ORDER BY ... DESC)；統計可用 AVG、MEDIAN、QUANTILE_CONT、STDDEV、CORR。
- 結果欄位用簡短中文別名，例如 AS "在學學生數"。排序要有意義。最多 ${MAX_ROWS} 列。`;

const SCHOOLS_SCHEMA = `表 schools：學校基本資料（每校一列，可用 "學校統計處代碼" 與其他表 JOIN）
  "學校統計處代碼" 文字、"學校名稱" 文字、"設立別" 文字、"學校類別" 文字、"縣市" 文字、"區域" 文字 可能的值：北部 | 中部 | 南部 | 東部 | 離島
  問到北部、中部、南部、東部或某縣市的學校時，JOIN schools 篩選 "區域" 或 "縣市"。`;

export interface AskEnv {
  apiKey: string;
  model: string;
  tables: CatalogTable[];
  schools: SchoolInfo[];
  view: ViewContext | null;
  history: { q: string; sql?: string }[];
}

const historyText = (h: AskEnv['history']) =>
  h.slice(-3).map((x) => `使用者問：${x.q}\n當時查詢：${x.sql || '（無）'}`).join('\n\n');
const ctxText = (v: ViewContext | null) =>
  v
    ? `\n（使用者目前在看：表 ${v.id}「${v.name}」，${v.level}層級，${v.year} 學年度，比較對象${v.peer}。問題沒提到其他指標時，就是在問這個指標。）`
    : '';
function entityHint(q: string, schools: SchoolInfo[]): string {
  const ss = findSchools(q, schools);
  if (!ss.length) return '';
  return '\n問題提到的學校（篩選學校時請用代碼）：' + ss.map((s) => `${s.name}="學校統計處代碼"='${s.code}'`).join('；');
}

export async function pickTables(q: string, env: AskEnv): Promise<{ tables: string[]; reason?: string }> {
  const byId = new Map(env.tables.map((t) => [t.id, t]));
  const cands = candidateTables(q, env.tables, env.view);
  const rest = env.tables.filter((t) => !cands.includes(t.id));
  const sys = `你是教育部大學校院校務資訊公開平台的資料助理。根據使用者問題，挑出回答所需的資料表（1～3 張，越少越好）。
只回傳 JSON，不要其他文字：{"tables":["表名",...],"reason":"一句話說明選擇理由"}
完全沒有相關資料時 tables 給 []，reason 說明平台沒有這類資料。
選表原則：問學系選層級「系所」的表，問全校選層級「校」的表；標題含「(110學年度以前)」「(111學年度起)」是同一指標拆兩段，問跨兩段的趨勢才兩張都選，否則選年度涵蓋問題年度的那張。

最可能相關的表（表名 | 標題 | 層級 | 年度 | 欄位）：
${cands.map((id) => tableLine(byId.get(id)!, true)).join('\n')}

其他表（表名 | 標題）：
${rest.map((t) => tableLine(t, false)).join('\n')}`;
  const msgs: Msg[] = [{ role: 'system', content: sys }];
  if (env.history.length) msgs.push({ role: 'user', content: '先前對話（這次可能是追問）：\n' + historyText(env.history) });
  msgs.push({ role: 'user', content: q + ctxText(env.view) });
  const raw = await chat(env.apiKey, env.model, msgs);
  const r = parseJSON(raw) || {};
  let ids: string[] = Array.isArray(r.tables) ? (r.tables as string[]) : env.tables.map((t) => t.id).filter((id) => new RegExp(`\\b${id}\\b`).test(raw));
  ids = ids.filter((id) => byId.has(id)).slice(0, 3);
  return { tables: ids, reason: typeof r.reason === 'string' ? r.reason : undefined };
}

export async function writeSQL(q: string, ids: string[], env: AskEnv, fix?: { raw: string; msg: string }): Promise<Plan> {
  const byId = new Map(env.tables.map((t) => [t.id, t]));
  const fence = '```';
  const stat = isStatQuestion(q)
    ? `
【統計問題】這題之後會由 Python 做檢定／迴歸，所以 SQL 只負責取出「未彙總的明細資料」：一列一個學校（或學校×學年度、學校×系所），保留要分析的數值欄與分組欄（"學校名稱"、"學校統計處代碼"、"設立別"、年度等），不要 GROUP 成單一數字、不要排名。最多 ${MAX_ROWS_STAT} 列。要和同類比較時，納入「一般大學」全部學校，並保留本校。`
    : '';
  const sys = `你是資料分析師，把使用者的問題寫成 DuckDB SQL，並決定圖表。
${RULES}${stat}

可用的表與欄位：
${schemaOf(ids, byId)}

${SCHOOLS_SCHEMA}

回覆格式固定為兩個區塊，不要其他文字：
${fence}sql
SELECT ...
${fence}
${fence}json
{"title":"圖表標題","chart":{"type":"bar|hbar|line|scatter|none","x":"x 軸欄名","y":["數值欄名"],"series":"分組欄名或空字串"},"notes":"給使用者的口徑說明（年度、學制、篩選條件），一到兩句"}
${fence}
圖表原則：比較各校或各系用 bar（超過 8 項用 hbar）；年度趨勢用 line，x 為年度欄，多校多系時 series 填分組欄；兩個數值的關係用 scatter；單一數字或文字清單用 none。x、y、series 必須是 SQL 結果的欄名（別名）。`;
  const msgs: Msg[] = [{ role: 'system', content: sys }];
  if (env.history.length) msgs.push({ role: 'user', content: '先前對話（這次可能是追問）：\n' + historyText(env.history) });
  msgs.push({ role: 'user', content: q + entityHint(q, env.schools) + ctxText(env.view) });
  if (fix) msgs.push({ role: 'assistant', content: fix.raw }, { role: 'user', content: fix.msg + '\n請修正後，照同樣格式重新回傳 sql 與 json 兩個區塊。' });
  const raw = await chat(env.apiKey, env.model, msgs);
  const meta = (parseJSON(raw.replace(/```sql[\s\S]*?```/i, '')) || {}) as Partial<Plan>;
  let sql = (raw.match(/```sql\s*([\s\S]*?)```/i) || [])[1] || (meta.sql as string) || '';
  if (!sql) {
    const m = raw.match(/(WITH|SELECT)\b[\s\S]*?(;|$)/i);
    sql = m ? m[0] : '';
  }
  sql = sql.trim().replace(/;+\s*$/, '');
  return { ...meta, sql, raw, tables: ids };
}

export async function writePython(
  q: string, cols: string[], rows: Record<string, unknown>[], env: AskEnv, fix?: { code: string; err: string },
): Promise<string> {
  const fence = '```';
  const types = cols.map((c) => `${c}（${rows.some((r) => typeof r[c] === 'number') ? '數值' : '文字'}）`).join('、');
  const sys = `你是統計分析師。使用者問了一個需要統計計算的問題，資料已查好，放在 pandas DataFrame 變數 df（共 ${rows.length} 列）。
請寫一段 Python 程式來回答，已經匯入好：pd、np、stats（scipy.stats）、sm（statsmodels.api）、smf（statsmodels.formula.api）。不要再 import、不要讀寫檔案、不要畫圖。
欄位：${types}
前幾列：${JSON.stringify(rows.slice(0, 5).map((r) => cols.map((c) => r[c])))}
規則：
- 欄名含括號、%等符號，用 df["欄名"] 取用；smf 公式的欄名請先 rename 成簡短英文。
- 先 dropna；樣本少於 5 筆就 print 說明無法檢定。
- 依問題選方法：趨勢→linregress＋kendalltau；兩組差異→Welch t 與 Mann-Whitney、Cohen d；三組以上→ANOVA／Kruskal；相關→Pearson＋Spearman；回歸→OLS（cov_type="HC3"），列出係數、p 值、R²。學年度要先轉成整數。
- 本校是東海大學（學校名稱含「東海」）：有的話，另外 print 本校的數值、在全部學校中的百分位或殘差。
- 全部用 print 輸出，標籤用繁體中文，數字取到合理的小數位；總輸出不超過 40 行。最後 print 一行「樣本數 n=…」。
只回傳一個 ${fence}python 程式區塊，不要其他文字。`;
  const msgs: Msg[] = [{ role: 'system', content: sys }, { role: 'user', content: q }];
  if (fix) msgs.push({ role: 'assistant', content: fence + 'python\n' + fix.code + '\n' + fence }, { role: 'user', content: '執行時出錯：\n' + fix.err + '\n請修正後，重新回傳完整程式。' });
  const raw = await chat(env.apiKey, env.model, msgs);
  return ((raw.match(/```(?:python)?\s*([\s\S]*?)```/i) || [])[1] || raw).trim();
}

export async function explain(q: string, plan: Plan, cols: string[], rows: Record<string, unknown>[], truncated: boolean, env: AskEnv): Promise<string> {
  const byId = new Map(env.tables.map((t) => [t.id, t]));
  const sys = plan.py
    ? `你是校務研究助理，用繁體中文寫統計結論，要簡潔有力，給主管看。只能使用下方的數字，不可自行推測。
固定格式：
第一行：「**結論：…**」一句話直接回答（有沒有顯著、差多少、方向），不超過 30 字。
接著最多 3 點，每點一行、以「- 」開頭、每點不超過 25 字，只放最關鍵的數字（平均或係數、p 值、效果量／R²、本校位置）。
最後一行以「提醒：」開頭，一句話（例如：這是關聯不是因果、樣本是全部學校）。
p<0.05 才說顯著。不要列出所有統計量、不要提程式、不要結語。
遇到問「為什麼、原因、怎麼辦」：先照結果說出數字與變化，再明確寫一行「提醒：公開資料只能看出變化，看不出原因，需另查○○」（○○ 依題目填，例如該系招生管道、校內填報資料），絕不推測原因。
比較的學校數一律用結果裡實際的「N 校」，不要說名單上的總校數。`
    : `你是校務研究助理，用繁體中文回答。只能使用下方查詢結果裡的數字，不可推測或補充結果以外的數字或原因。
第一句直接回答問題（含年度與數字），接著用 2～4 點列出重點（名次、差距、變化），每點一行、以「- 」開頭。
數字照結果的寫法與單位。結果是空的就說查不到，並說明可能原因。不要重複整張表、不要提 SQL、不要結語。
遇到問「為什麼、原因、怎麼辦」：先照結果說出數字與變化，再明確寫一行「提醒：公開資料只能看出變化，看不出原因，需另查○○」（○○ 依題目填，例如該系招生管道、校內填報資料），絕不推測原因。
比較的學校數一律用結果裡實際的「N 校」，不要說名單上的總校數。`;
  const user = `問題：${q}
資料來源：${plan.tables.map((id) => byId.get(id)?.title).join('；')}
口徑：${plan.notes || '無'}
查詢結果（共 ${rows.length}${truncated ? '+' : ''} 列，以下最多 ${plan.py ? 15 : 60} 列）：
${JSON.stringify({ columns: cols, rows: rows.slice(0, plan.py ? 15 : 60).map((r) => cols.map((c) => r[c])) })}${plan.py ? `\n\nPython 統計計算輸出（以此為準回答，p<0.05 才說「達統計顯著」，並提醒相關不等於因果、樣本是全部學校而非抽樣）：\n${plan.py.out}` : ''}`;
  return chat(env.apiKey, env.model, [{ role: 'system', content: sys }, { role: 'user', content: user }], 0.2);
}
