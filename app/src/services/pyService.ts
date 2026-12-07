/**
 * 在瀏覽器內執行 Python（Pyodide）。第一次使用才會從 CDN 下載 Python 與 numpy／pandas／scipy／statsmodels，
 * 之後瀏覽器會快取。AI 問答遇到統計問題時，由 AI 寫 Python 程式，在這裡對查詢結果（df）執行。
 */
const PYODIDE_VERSION = '0.29.3';
const BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

interface PyodideApi {
  loadPackage: (names: string[], opts?: { messageCallback?: (m: string) => void; errorCallback?: (m: string) => void }) => Promise<void>;
  runPython: (code: string) => unknown;
  globals: { get: (name: string) => (...args: unknown[]) => unknown; set: (name: string, v: unknown) => void };
}

const RUNNER = `
import io, json, contextlib, traceback, warnings
import numpy as np, pandas as pd
from scipy import stats
import statsmodels.api as sm
import statsmodels.formula.api as smf
warnings.filterwarnings("ignore")
pd.set_option("display.width", 200); pd.set_option("display.max_columns", 30); pd.set_option("display.float_format", lambda x: f"{x:,.4f}")

def run_user_code(code, payload):
    p = json.loads(payload)
    df = pd.DataFrame(p["rows"], columns=p["cols"])
    for c in df.columns:
        if df[c].dtype == object:
            conv = pd.to_numeric(df[c], errors="coerce")
            if conv.notna().sum() >= max(1, int(0.9 * df[c].notna().sum())) and df[c].notna().sum() > 0:
                df[c] = conv
    buf = io.StringIO()
    err = ""
    try:
        with contextlib.redirect_stdout(buf):
            exec(code, {"df": df, "pd": pd, "np": np, "stats": stats, "sm": sm, "smf": smf})
    except Exception:
        err = traceback.format_exc(limit=3)
    return json.dumps({"out": buf.getvalue()[:6000], "err": err[-1500:]}, ensure_ascii=False)
`;

let pyPromise: Promise<PyodideApi> | null = null;
let progress: ((msg: string) => void) | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('無法下載 Python 執行環境（網路被擋或離線）'));
    document.head.appendChild(el);
  });
}

export function getPython(onProgress?: (msg: string) => void): Promise<PyodideApi> {
  if (onProgress) progress = onProgress;
  pyPromise ??= (async () => {
    progress?.('下載 Python 執行環境…');
    await loadScript(BASE + 'pyodide.js');
    const w = window as unknown as { loadPyodide: (o: { indexURL: string }) => Promise<PyodideApi> };
    const py = await w.loadPyodide({ indexURL: BASE });
    progress?.('下載統計套件（numpy、pandas、scipy、statsmodels），第一次約需十幾到三十秒…');
    await py.loadPackage(['numpy', 'pandas', 'scipy', 'statsmodels']);
    py.runPython(RUNNER);
    return py;
  })().catch((e) => {
    pyPromise = null;
    throw e;
  });
  return pyPromise;
}

/** 對查詢結果執行 AI 寫的 Python（變數 df 是結果表；用 print 輸出） */
export async function runCode(
  cols: string[],
  rows: Record<string, unknown>[],
  code: string,
  onProgress?: (msg: string) => void,
): Promise<{ out: string; err: string }> {
  const py = await getPython(onProgress);
  py.globals.set('_code', code);
  py.globals.set('_payload', JSON.stringify({ cols, rows: rows.map((r) => cols.map((c) => r[c] ?? null)) }));
  return JSON.parse(py.runPython('run_user_code(_code, _payload)') as string);
}
