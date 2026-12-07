import analysisSrc from '../py/analysis.py?raw';

/**
 * 在瀏覽器內執行 Python（Pyodide）。第一次使用才會從 CDN 下載 Python 與 numpy／pandas／scipy／statsmodels，
 * 之後瀏覽器會快取。分析程式在 src/py/analysis.py，也可以直接用一般 Python 執行。
 */
const PYODIDE_VERSION = '0.29.3';
const BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

interface PyodideApi {
  loadPackage: (names: string[], opts?: { messageCallback?: (m: string) => void; errorCallback?: (m: string) => void }) => Promise<void>;
  runPython: (code: string) => unknown;
  globals: { get: (name: string) => (...args: unknown[]) => unknown };
}

let pyPromise: Promise<PyodideApi> | null = null;
let progress: ((msg: string) => void) | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('無法下載 Python 執行環境（網路被擋或離線）：' + src));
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
    await py.loadPackage(['numpy', 'pandas', 'scipy', 'statsmodels'], {
      messageCallback: (m) => progress?.(m),
      errorCallback: (m) => progress?.(m),
    });
    py.runPython(analysisSrc);
    return py;
  })().catch((e) => {
    pyPromise = null;
    throw e;
  });
  return pyPromise;
}

export async function runAnalysis(payload: unknown, onProgress?: (msg: string) => void): Promise<AnalysisResult> {
  const py = await getPython(onProgress);
  const out = py.globals.get('run')(JSON.stringify(payload)) as string;
  const res = JSON.parse(out);
  if (res.error) throw new Error(res.error);
  return res as AnalysisResult;
}

export interface AnalysisTable {
  title: string;
  head: string[];
  rows: (string | number)[][];
}
export interface AnalysisResult {
  title: string;
  bullets: string[];
  tables: AnalysisTable[];
  notes: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  chart: any;
}
