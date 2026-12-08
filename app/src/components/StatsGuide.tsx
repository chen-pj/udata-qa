import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { CatalogTable, PeerGroupKey } from '../types';
import { PEER_GROUP_OPTIONS, getMetricColumns } from '../utils/catalogUtils';

type Kind = 'trend' | 'diff' | 'corr' | 'reg';
const KINDS: { key: Kind; label: string; hint: string; example: string }[] = [
  { key: 'trend', label: '趨勢分析', hint: '近年是上升還是下降？本校比同類學校快還是慢？', example: '東海的新生註冊率近年是上升還是下降？趨勢有沒有統計顯著？' },
  { key: 'diff', label: '差異分析', hint: '公私立、不同地區有沒有顯著差別？前後兩年有沒有變？', example: '公立和私立大學的新生註冊率有沒有顯著差異？' },
  { key: 'corr', label: '相關係數', hint: '兩個指標是不是一起變高或變低？', example: '招生名額和新生註冊率有沒有顯著相關？' },
  { key: 'reg', label: '回歸', hint: '用幾個指標去解釋另一個，本校比預期好還是差？', example: '用招生名額與境外生人數解釋新生註冊率，東海高於還是低於預期？' },
];

export function StatsGuide({ tables, onAsk }: { tables: CatalogTable[]; onAsk: (q: string) => void }) {
  const [kind, setKind] = useState<Kind>('trend');
  const usable = useMemo(() => tables.filter((t) => t.levelLabel === '全校' && t.time_col && getMetricColumns(t).length > 0), [tables]);
  const [tid, setTid] = useState('stat_university_registration_rate');
  const table = usable.find((t) => t.id === tid) || usable[0];
  const cols = table ? getMetricColumns(table) : [];
  const [y, setY] = useState('');
  const [xs, setXs] = useState<string[]>([]);
  const [peer, setPeer] = useState<PeerGroupKey>('general');
  const [by, setBy] = useState('設立別');
  const yName = cols.find((c) => c.name === y)?.name || cols[cols.length - 1]?.name || '';
  const xUse = xs.filter((n) => n !== yName && cols.some((c) => c.name === n));
  const peerLabel = PEER_GROUP_OPTIONS.find((p) => p.key === peer)?.label || '一般大學';
  const title = table?.cleanTitle || '';

  const question = useMemo(() => {
    if (!table) return '';
    const base = `（報表：${title}；比較對象：${peerLabel}）`;
    if (kind === 'trend') return `請做趨勢分析：「${yName}」近年是上升還是下降？本校的變化速度和${peerLabel}相比如何？有沒有統計顯著？${base}`;
    if (kind === 'diff') return `請做差異分析：${peerLabel}中，不同「${by}」的「${yName}」有沒有統計顯著差異？本校屬於哪一組、位置如何？${base}`;
    if (kind === 'corr') return xUse.length ? `請做相關分析：「${xUse[0]}」和「${yName}」有沒有統計顯著相關？相關多強？${base}` : '';
    return xUse.length ? `請做回歸分析：用「${xUse.join('」「')}」解釋「${yName}」，列出各變數的係數與 p 值、R²，並說明本校比預期高還是低。${base}` : '';
  }, [kind, table, title, yName, xUse, peerLabel, by]);

  const sel = 'w-full rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-[15px] text-white focus:border-[#c9a54c] focus:outline-none [&>option]:text-[#1f2937]';
  const lab = 'mb-1 block text-[14px] text-white/60';
  const needX = kind === 'corr' || kind === 'reg';
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  const shown = edited ? text : question;

  return (
    <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
      <aside className="sidebar-scroll flex w-full shrink-0 flex-col gap-4 overflow-y-auto bg-[#1f3350] p-4 text-white lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-[276px]">
        <div>
          <div className="mb-2 text-[15px] font-semibold text-white/90">分析方法</div>
          <div className="space-y-1.5">
            {KINDS.map((k) => (
              <button key={k.key} type="button" onClick={() => { setKind(k.key); setEdited(false); }}
                className={`block w-full rounded-lg px-3 py-2 text-left transition-colors ${kind === k.key ? 'bg-white/20' : 'hover:bg-white/10'}`}>
                <div className="text-[16px] font-semibold">{k.label}</div>
                <div className="text-[13px] leading-snug text-white/65">{k.hint}</div>
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className={lab}>報表</label>
          <select value={table?.id || ''} onChange={(e) => { setTid(e.target.value); setY(''); setXs([]); setEdited(false); }} className={sel}>
            {usable.map((t) => <option key={t.id} value={t.id}>{t.cleanTitle}</option>)}
          </select>
        </div>
        <div>
          <label className={lab}>{needX ? '要解釋的指標（Y）' : '指標'}</label>
          <select value={yName} onChange={(e) => { setY(e.target.value); setEdited(false); }} className={sel}>
            {cols.map((c) => <option key={c.name}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className={lab}>比較對象</label>
          <select value={peer} onChange={(e) => { setPeer(e.target.value as PeerGroupKey); setEdited(false); }} className={sel}>
            {PEER_GROUP_OPTIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </div>
        {kind === 'diff' && (
          <div>
            <label className={lab}>分組依據</label>
            <select value={by} onChange={(e) => { setBy(e.target.value); setEdited(false); }} className={sel}>
              <option>設立別</option><option>區域</option><option>學校類別</option>
            </select>
          </div>
        )}
        {needX && (
          <div>
            <label className={lab}>{kind === 'corr' ? '另一個指標（選 1 個）' : '用來解釋的指標（可多選）'}</label>
            <div className="flex flex-wrap gap-1.5">
              {cols.filter((c) => c.name !== yName).map((c) => {
                const on = xUse.includes(c.name);
                return (
                  <button key={c.name} type="button"
                    onClick={() => { setEdited(false); setXs(kind === 'corr' ? (on ? [] : [c.name]) : on ? xUse.filter((n) => n !== c.name) : [...xUse, c.name]); }}
                    className={`rounded-full border px-2.5 py-1 text-[13.5px] ${on ? 'border-[#c9a54c] bg-[#c9a54c]/25 text-white' : 'border-white/20 text-white/75 hover:border-white/50'}`}>
                    {on ? '✓ ' : ''}{c.name}
                  </button>
                );
              })}
              {cols.length < 2 && <span className="text-[13.5px] text-white/50">這張報表只有一個數值欄位，請換一張報表。</span>}
            </div>
          </div>
        )}
      </aside>

      <div className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-7">
        <div className="mx-auto max-w-6xl space-y-5">
          <header className="space-y-3">
            <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]">
              <span>分析工具</span>
              <ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" />
              <span className="font-medium text-[#1f3350]">統計分析</span>
            </div>
            <h1 className="font-serif-tc text-[24px] font-bold tracking-tight text-[#1f3350] sm:text-[30px]">統計分析</h1>
            <p className="text-[15px] text-[#64748b]">在左邊選方法和指標，系統會幫你寫好問題，交給 AI 用 Python（scipy、statsmodels）在你的瀏覽器內計算，再用白話說明。</p>
          </header>

          <ol className="grid gap-3 sm:grid-cols-3">
            {['在左邊選分析方法、報表和指標', '確認下方寫好的問題（可以改成自己的話）', '按「交給 AI 分析」，會切到 AI 問答頁，右邊顯示結果'].map((t, i) => (
              <li key={t} className="flex items-start gap-3 rounded-2xl border border-[#e5e1d8] bg-white p-4 text-[15px] text-[#334155]">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1f3350] text-[14px] font-bold text-white">{i + 1}</span>{t}
              </li>
            ))}
          </ol>
          <section className="space-y-4 rounded-2xl border border-[#e5e1d8] bg-white p-5">
            <div className="text-[14.5px] font-medium text-[#64748b]">要問 AI 的問題（可以直接修改）</div>
            <textarea value={shown} onChange={(e) => { setText(e.target.value); setEdited(true); }} rows={4}
              placeholder={needX ? '請先在左邊選好指標' : ''}
              className="w-full rounded-lg border border-[#e5e1d8] bg-[#faf9f6] p-3 text-[16px] leading-relaxed text-[#1f2937] focus:border-[#c9a54c] focus:outline-none" />
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" disabled={!shown.trim()} onClick={() => onAsk(shown.trim())}
                className="rounded-full bg-[#1f3350] px-6 py-2 text-[16px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">交給 AI 分析（結果在 AI 問答頁）</button>
              <span className="text-[13.5px] text-[#94a3b8]">第一次需下載 Python 和統計套件（約 40～60MB），之後會快取。</span>
            </div>
          </section>

          <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5">
            <div className="font-serif-tc text-[17px] font-bold text-[#1f3350]">也可以到「AI 問答」用自己的話問</div>
            <ul className="mt-2 space-y-1.5 text-[15.5px] text-[#475569]">
              {KINDS.map((k) => (
                <li key={k.key}><button type="button" className="text-left hover:text-[#1f6bd1] hover:underline" onClick={() => onAsk(k.example)}>・{k.label}：{k.example}</button></li>
              ))}
            </ul>
            <p className="mt-3 text-[13.5px] leading-relaxed text-[#94a3b8]">提醒：這裡的學校是「全部學校」而不是抽樣，p 值僅作差異大小的參考；相關和回歸只代表關聯，不是因果。</p>
          </section>
        </div>
      </div>
    </div>
  );
}
