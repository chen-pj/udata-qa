import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Download } from 'lucide-react';
import type { RawDataResult } from '../types';
import { TUNGHAI_CODE } from '../utils/catalogUtils';

interface DataTableCardProps {
  title: string;
  data: RawDataResult;
  loading: boolean;
  onlyFocusSchool: boolean;
  onToggleOnlyFocusSchool: (val: boolean) => void;
  focusSchoolName: string;
  year: string | number;
}

export const DataTableCard: React.FC<DataTableCardProps> = ({
  title,
  data,
  loading,
  onlyFocusSchool,
  onToggleOnlyFocusSchool,
  focusSchoolName,
  year,
}) => {
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const schoolCodeCol = useMemo(
    () =>
      data.columns.find(
        (c) =>
          c === '學校統計處代碼' ||
          c === '學校代碼' ||
          c === 'school_code' ||
          c.includes('學校代碼'),
      ) || null,
    [data.columns],
  );

  const sortedRows = useMemo(() => {
    if (!sortCol) return data.rows;
    const copy = [...data.rows];
    copy.sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      const na = Number(String(va ?? '').replace(/,/g, ''));
      const nb = Number(String(vb ?? '').replace(/,/g, ''));
      const bothNum =
        va !== null &&
        va !== '' &&
        vb !== null &&
        vb !== '' &&
        !Number.isNaN(na) &&
        !Number.isNaN(nb);
      if (bothNum) {
        return sortDir === 'asc' ? na - nb : nb - na;
      }
      const sa = String(va ?? '');
      const sb = String(vb ?? '');
      return sortDir === 'asc'
        ? sa.localeCompare(sb, 'zh-Hant')
        : sb.localeCompare(sa, 'zh-Hant');
    });
    return copy;
  }, [data.rows, sortCol, sortDir]);

  const handleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  };

  const handleDownloadCsv = () => {
    if (data.columns.length === 0) return;
    const escapeCell = (val: unknown) => {
      const s = val === null || val === undefined ? '' : String(val);
      if (/[",\n\r]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const header = data.columns.map(escapeCell).join(',');
    const body = sortedRows
      .map((row) => data.columns.map((c) => escapeCell(row[c])).join(','))
      .join('\n');
    // UTF-8 BOM for clean Traditional Chinese opening in Excel
    const csvContent = `\uFEFF${header}\n${body}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title}_${year || 'all'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rounded-2xl border border-[#e5e1d8] bg-white p-5 sm:p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-serif-tc text-lg font-bold text-[#1f3350]">原始明細資料表</h3>
          <p className="mt-0.5 text-[14.5px] text-[#64748b] tabular-nums">
            目前顯示 {sortedRows.length.toLocaleString('zh-TW')} 筆資料（點擊欄位標題可排序）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg bg-[#f4f2ee] p-0.5 text-[14.5px]">
            <button
              type="button"
              onClick={() => onToggleOnlyFocusSchool(false)}
              className={`rounded-md px-2.5 py-1.5 font-medium transition-colors whitespace-nowrap ${
                !onlyFocusSchool
                  ? 'bg-white text-[#1f3350] shadow-xs'
                  : 'text-[#64748b] hover:text-[#1f3350]'
              }`}
            >
              比較學校明細
            </button>
            <button
              type="button"
              onClick={() => onToggleOnlyFocusSchool(true)}
              className={`rounded-md px-2.5 py-1.5 font-medium transition-colors whitespace-nowrap ${
                onlyFocusSchool
                  ? 'bg-white text-[#1f3350] shadow-xs'
                  : 'text-[#64748b] hover:text-[#1f3350]'
              }`}
            >
              僅看{focusSchoolName}
            </button>
          </div>

          <button
            type="button"
            disabled={sortedRows.length === 0}
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1f3350] bg-[#1f3350] px-3.5 py-1.5 text-[14.5px] font-medium text-white transition-colors hover:bg-[#17283f] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            下載 CSV
          </button>
        </div>
      </div>

      <div className="mt-4">
        {loading ? (
          <div className="py-12 text-center text-[14.5px] text-[#64748b]">正在讀取資料表…</div>
        ) : sortedRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#e5e1d8] bg-[#faf9f6] py-10 text-center text-[14.5px] text-[#64748b]">
            目前篩選條件下無原始資料列
          </div>
        ) : (
          <div className="table-scroll max-h-[400px] overflow-auto rounded-xl border border-[#ece8df]">
            <table className="w-full border-collapse text-left text-[14.5px]">
              <thead className="sticky top-0 z-10 bg-[#f7f5f0] text-[#1f3350]">
                <tr>
                  {data.columns.map((col) => (
                    <th
                      key={col}
                      onClick={() => handleSort(col)}
                      className="cursor-pointer select-none border-b border-[#e5e1d8] px-3.5 py-2.5 font-semibold whitespace-nowrap hover:bg-[#efeae0]"
                    >
                      <span className="inline-flex items-center gap-1">
                        {col}
                        {sortCol === col &&
                          (sortDir === 'asc' ? (
                            <ArrowUp className="h-3 w-3 text-[#c9a54c]" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-[#c9a54c]" />
                          ))}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0ede6]">
                {sortedRows.map((row, idx) => {
                  const isThu =
                    schoolCodeCol !== null &&
                    String(row[schoolCodeCol] ?? '').trim() === TUNGHAI_CODE;
                  return (
                    <tr
                      key={idx}
                      className={
                        isThu
                          ? 'bg-[#e07a2e]/10 font-medium text-[#1f2937]'
                          : 'hover:bg-[#faf9f6] text-[#334155]'
                      }
                    >
                      {data.columns.map((col) => {
                        const raw = row[col];
                        const isNum =
                          typeof raw === 'number' ||
                          (typeof raw === 'string' &&
                            raw.trim() !== '' &&
                            !Number.isNaN(Number(raw.replace(/,/g, ''))) &&
                            col !== schoolCodeCol &&
                            !col.includes('代碼'));
                        const displayText =
                          raw === null || raw === undefined || raw === ''
                            ? '—'
                            : typeof raw === 'number'
                              ? raw.toLocaleString('zh-TW')
                              : String(raw);
                        const isLongText = !isNum && displayText.length > 40;
                        return (
                          <td
                            key={col}
                            title={isLongText ? displayText : undefined}
                            className={`px-3.5 py-2.5 ${
                              isLongText ? 'max-w-[280px] truncate' : 'whitespace-nowrap'
                            } ${isNum ? 'text-right tabular-nums' : 'text-left'} ${
                              isThu && col === '學校名稱' ? 'text-[#e07a2e] font-bold' : ''
                            }`}
                          >
                            {displayText}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
