import React, { useEffect, useMemo, useState } from 'react';
import type { CatalogTable, ExtraFilter } from '../types';
import { duckdbEngine } from '../services/duckdbService';

/** 系名關鍵字比對到的系所清單：預設全選，使用者可取消不想比較的 */

interface Props {
  ready: boolean;
  table: CatalogTable | null;
  department: string;
  /** 學制、日夜間等篩選（不含取消勾選） */
  extra: ExtraFilter[];
  excluded: Set<string>;
  onChange: (next: Set<string>) => void;
}

const short = (n: string) => n.replace(/^.*學校財團法人/, '').replace(/^國立/, '');
export const deptKey = (code: string, dept: string) => `${code}\u0001${dept}`;

export function DeptPicker({ ready, table, department, extra, excluded, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ code: string; school: string; dept: string }[]>([]);
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!ready || !table || !department) {
      setItems([]);
      return;
    }
    let cancelled = false;
    duckdbEngine
      .queryDeptMatches({ table, department, extra })
      .then((r) => !cancelled && setItems(r))
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [ready, table, department, extra]);

  const groups = useMemo(() => {
    const m = new Map<string, { school: string; depts: { key: string; dept: string }[] }>();
    for (const it of items) {
      if (q && !(it.school + it.dept).includes(q)) continue;
      if (!m.has(it.code)) m.set(it.code, { school: it.school, depts: [] });
      m.get(it.code)!.depts.push({ key: deptKey(it.code, it.dept), dept: it.dept });
    }
    return [...m.entries()];
  }, [items, q]);

  if (!department || items.length === 0) return null;
  const keys = items.map((i) => deptKey(i.code, i.dept));
  const chosen = keys.filter((k) => !excluded.has(k)).length;
  const toggle = (k: string) => {
    const n = new Set(excluded);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    onChange(n);
  };
  const setMany = (ks: string[], include: boolean) => {
    const n = new Set(excluded);
    ks.forEach((k) => (include ? n.delete(k) : n.add(k)));
    onChange(n);
  };

  return (
    <div className="mt-3 rounded-xl border border-[#f0ede6] bg-[#faf9f6] px-4 py-3">
      <div className="flex flex-wrap items-center gap-3 text-[14.5px]">
        <span className="font-medium text-[#1f3350]">
          「{department}」比對到 {items.length} 個系所，目前比較 {chosen} 個
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} className="text-[#2f80ed] hover:underline">
          {open ? '收合清單' : '自己挑選要比較哪些'}
        </button>
        {excluded.size > 0 && (
          <button type="button" onClick={() => onChange(new Set())} className="text-[#64748b] hover:underline">
            恢復全選
          </button>
        )}
      </div>
      {open && (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-3 text-[14px]">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="在清單中找學校或系名"
              className="w-[220px] rounded-lg border border-[#e5e1d8] bg-white px-3 py-1 text-[14px] focus:border-[#c9a54c] focus:outline-none"
            />
            <button type="button" className="text-[#2f80ed] hover:underline" onClick={() => setMany(keys, true)}>全選</button>
            <button type="button" className="text-[#2f80ed] hover:underline" onClick={() => setMany(keys, false)}>全不選</button>
          </div>
          <div className="mt-2 max-h-[280px] overflow-y-auto rounded-lg border border-[#ece8df] bg-white p-2">
            {groups.map(([code, g]) => (
              <div key={code} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-[#f4f2ee] py-1.5 last:border-0">
                <span className="w-[140px] shrink-0 text-[14px] font-medium text-[#1f3350]">{short(g.school)}</span>
                {g.depts.map((d) => (
                  <label key={d.key} className="inline-flex cursor-pointer items-center gap-1.5 text-[14px] text-[#334155]">
                    <input type="checkbox" checked={!excluded.has(d.key)} onChange={() => toggle(d.key)} className="h-4 w-4 accent-[#1f3350]" />
                    {d.dept}
                  </label>
                ))}
              </div>
            ))}
          </div>
          <p className="mt-2 text-[13px] text-[#94a3b8]">只列出最新學年度、符合目前學制與日夜間篩選的系所；取消勾選後，排名、趨勢圖與地圖都會一起更新。</p>
        </div>
      )}
    </div>
  );
}
