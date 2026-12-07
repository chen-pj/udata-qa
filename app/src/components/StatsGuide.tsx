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

  const sel = 'rounded-lg border border-[#e5e1d8] bg-[#faf9f6] px-3 py-1.5 text-[15.5px] text-[#1f3350] focus:border-[#c9a54c] focus:outline-none';
  const lab = 'text-[14.5px] font-medium text-[#64748b]';
  const needX = kind === 'corr' || kind === 'reg';
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  const shown = edited ? text : question;

  return (
    <div className="max-w-4xl space-y-5">
      <header className="space-y-3">
        <div className="flex items-center gap-1.5 text-[14.5px] text-[#64748b]">
          <span>分析工具</span>
          <ChevronRight className="h-3.5 w-3.5 text-[#94a3b8]" />
          <span className="font-medium text-[#1f3350]">統計分析</span>
        </div>
        <h1 className="font-serif-tc text-[24px] font-bold tracking-tight text-[#1f3350] sm:text-[30px]">統計分析</h1>
        <p className="text-[15px] text-[#64748b]">選方法和指標，系統會幫你寫好問題，交給 AI 用 Python（scipy、statsmodels）在你的瀏覽器內計算，再用白話說明。</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {KINDS.map((k) => (
          <button key={k.key} type="button" onClick={() => { setKind(k.key); setEdited(false); }}
            className={`rounded-xl border p-4 text-left transition-colors ${kind === k.key ? 'border-[#1f3350] bg-[#1f3350] text-white' : 'border-[#e5e1d8] bg-white hover:border-[#c9a54c]'}`}>
            <div className="text-[17px] font-bold">{k.label}</div>
            <div className={`mt-1 text-[14px] leading-snug ${kind === k.key ? 'text-white/75' : 'text-[#64748b]'}`}>{k.hint}</div>
          </button>
        ))}
      </div>

      <section className="space-y-4 rounded-2xl border border-[#e5e1d8] bg-white p-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className={lab}>報表</span>
          <select value={table?.id || ''} onChange={(e) => { setTid(e.target.value); setY(''); setXs([]); setEdited(false); }} className={`${sel} max-w-[420px]`}>
            {usable.map((t) => <option key={t.id} value={t.id}>{t.cleanTitle}</option>)}
          </select>
          <span className={lab}>{needX ? '要解釋的指標（Y）' : '指標'}</span>
          <select value={yName} onChange={(e) => { setY(e.target.value); setEdited(false); }} className={`${sel} max-w-[340px]`}>
            {cols.map((c) => <option key={c.name}>{c.name}</option>)}
          </select>
          <span className={lab}>比較對象</span>
          <select value={peer} onChange={(e) => { setPeer(e.target.value as PeerGroupKey); setEdited(false); }} className={sel}>
            {PEER_GROUP_OPTIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
          {kind === 'diff' && (
            <>
              <span className={lab}>分組依據</span>
              <select value={by} onChange={(e) => { setBy(e.target.value); setEdited(false); }} className={sel}>
                <option>設立別</option><option>區域</option><option>學校類別</option>
              </select>
            </>
          )}
        </div>
        {needX && (
          <div>
            <div className={lab}>{kind === 'corr' ? '另一個指標（選 1 個）' : '用來解釋的指標（可多選）'}</div>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {cols.filter((c) => c.name !== yName).map((c) => {
                const on = xUse.includes(c.name);
                return (
                  <button key={c.name} type="button"
                    onClick={() => { setEdited(false); setXs(kind === 'corr' ? (on ? [] : [c.name]) : on ? xUse.filter((n) => n !== c.name) : [...xUse, c.name]); }}
                    className={`rounded-full border px-3 py-1 text-[14px] ${on ? 'border-[#2f80ed] bg-[#eaf2fe] text-[#1f3350]' : 'border-[#e5e1d8] text-[#475569] hover:border-[#c9a54c]'}`}>
                    {on ? '✓ ' : ''}{c.name}
                  </button>
                );
              })}
              {cols.length < 2 && <span className="text-[14px] text-[#94a3b8]">這張報表只有一個數值欄位，請換一張報表。</span>}
            </div>
          </div>
        )}
        <div>
          <div className={lab}>要問 AI 的問題（可以直接修改）</div>
          <textarea value={shown} onChange={(e) => { setText(e.target.value); setEdited(true); }} rows={3}
            placeholder={needX ? '請先選上面的指標' : ''}
            className="mt-1.5 w-full rounded-lg border border-[#e5e1d8] bg-[#faf9f6] p-3 text-[16px] leading-relaxed text-[#1f2937] focus:border-[#c9a54c] focus:outline-none" />
        </div>
        <div className="flex items-center gap-3">
          <button type="button" disabled={!shown.trim()} onClick={() => onAsk(shown.trim())}
            className="rounded-full bg-[#1f3350] px-6 py-2 text-[16px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">交給 AI 分析</button>
          <span className="text-[13.5px] text-[#94a3b8]">第一次需下載 Python 和統計套件（約 40～60MB），之後會快取。</span>
        </div>
      </section>

      <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5">
        <div className="font-serif-tc text-[17px] font-bold text-[#1f3350]">也可以直接到「AI 問答」用自己的話問</div>
        <ul className="mt-2 space-y-1.5 text-[15.5px] text-[#475569]">
          {KINDS.map((k) => (
            <li key={k.key}><button type="button" className="text-left hover:text-[#1f6bd1] hover:underline" onClick={() => onAsk(k.example)}>・{k.label}：{k.example}</button></li>
          ))}
        </ul>
        <p className="mt-3 text-[13.5px] leading-relaxed text-[#94a3b8]">提醒：這裡的學校是「全部學校」而不是抽樣，p 值僅作差異大小的參考；相關和回歸只代表關聯，不是因果。</p>
      </section>
    </div>
  );
}
