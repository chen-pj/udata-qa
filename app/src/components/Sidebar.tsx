import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import type { IndicatorGroup } from '../types';
import { CATEGORY_ORDER } from '../utils/catalogUtils';

interface SidebarProps {
  groups: IndicatorGroup[];
  selectedGroupKey: string | null;
  onSelectGroup: (key: string) => void;
  updatedAt: string | null;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  groups,
  selectedGroupKey,
  onSelectGroup,
  updatedAt,
  isOpenMobile,
  onCloseMobile,
}) => {
  const [search, setSearch] = useState('');
  // Multiple categories can be expanded simultaneously
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    () => new Set(CATEGORY_ORDER),
  );

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.cleanTitle.toLowerCase().includes(q) ||
        g.category.toLowerCase().includes(q) ||
        g.levels.some((l) => l.code.toLowerCase().includes(q)),
    );
  }, [groups, search]);

  const categorized = useMemo(() => {
    const map = new Map<string, IndicatorGroup[]>();
    for (const g of filteredGroups) {
      const list = map.get(g.category) || [];
      list.push(g);
      map.set(g.category, list);
    }
    const orderedKeys = Array.from(map.keys()).sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'zh-Hant');
    });
    return orderedKeys.map((cat) => ({
      category: cat,
      items: map.get(cat) || [],
    }));
  }, [filteredGroups]);

  const toggleCategory = (cat: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const isSearching = search.trim().length > 0;

  return (
    <>
      {isOpenMobile && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[276px] shrink-0 flex-col bg-[#1f3350] text-white transition-transform duration-200 lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:translate-x-0 ${
          isOpenMobile ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Top Search Box */}
        <div className="border-b border-white/10 p-4">
          <div className="flex items-center justify-between lg:hidden mb-3">
            <span className="font-serif-tc text-sm font-semibold text-white/90">
              公開報表目錄
            </span>
            <button
              type="button"
              onClick={onCloseMobile}
              className="rounded-md p-1 text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="關閉選單"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-white/50" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋指標名稱…"
              className="w-full rounded-lg border border-white/15 bg-white/10 py-2 pr-8 pl-9 text-[14.5px] text-white placeholder:text-white/50 focus:border-[#c9a54c] focus:bg-white/15 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-white/50 hover:text-white"
                aria-label="清除搜尋"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Multi-expandable Category Tree */}
        <nav className="sidebar-scroll flex-1 overflow-y-auto px-3 pb-3 pt-0 space-y-1.5">
          {categorized.length === 0 ? (
            <div className="px-3 py-8 text-center text-[14.5px] text-white/55">
              {groups.length === 0 ? '尚未載入報表目錄' : '找不到符合關鍵字的指標'}
            </div>
          ) : (
            categorized.map(({ category, items }) => {
              const isExpanded = isSearching || expandedCategories.has(category);
              return (
                <div key={category} className="pt-0">
                  <button
                    type="button"
                    onClick={() => toggleCategory(category)}
                    className="sticky top-0 z-10 flex w-full items-center justify-between rounded-lg bg-[#1f3350] px-2.5 py-2 text-left text-[14.5px] font-semibold text-white/90 transition-colors hover:bg-[#2a4262]"
                  >
                    <span className="flex items-center gap-2">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[#c9a54c]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-white/55" />
                      )}
                      <span>{category}</span>
                    </span>
                    <span className="tabular-nums text-[14px] font-normal text-white/50">
                      {items.length}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="mt-1 space-y-0.5 pl-3">
                      {items.map((item) => {
                        const isSelected = item.key === selectedGroupKey;
                        const yearSub = item.maxYear
                          ? `資料至 ${item.maxYear} ${item.timeColLabel}`
                          : '尚無年度標記';
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => {
                              onSelectGroup(item.key);
                              onCloseMobile();
                            }}
                            className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                              isSelected
                                ? 'bg-white/14 text-white ring-1 ring-[#c9a54c]/70'
                                : 'text-white/75 hover:bg-white/8 hover:text-white'
                            }`}
                          >
                            <div className="text-[14.5px] font-medium leading-snug">
                              {item.cleanTitle}
                            </div>
                            <div
                              className={`mt-0.5 text-[14px] tabular-nums ${
                                isSelected ? 'text-[#e5ca7e]' : 'text-white/50'
                              }`}
                            >
                              {yearSub}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </nav>

        {/* Bottom Source & Update Info */}
        <div className="border-t border-white/10 px-4 py-3 text-[14px] leading-relaxed text-white/60">
          <div>資料來源：教育部大專校院校務資訊公開平台</div>
          <div className="mt-0.5 tabular-nums">
            更新日期：{updatedAt || '依網站 data 目錄資料為準'}
          </div>
        </div>
      </aside>
    </>
  );
};
