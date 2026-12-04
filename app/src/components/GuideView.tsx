import React from 'react';
import { FolderOpen } from 'lucide-react';
import type { DataStatus } from '../types';
import { PEER_GROUP_OPTIONS } from '../utils/catalogUtils';

interface GuideViewProps {
  dataStatus: DataStatus;
  tableCount: number;
  schoolCount: number;
  onSelectLocalFolder: (files: FileList) => void;
}

export const GuideView: React.FC<GuideViewProps> = ({
  dataStatus,
  tableCount,
  schoolCount,
  onSelectLocalFolder,
}) => {
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <section className="rounded-2xl border border-[#e5e1d8] bg-white p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
        <h2 className="font-serif-tc text-xl font-bold text-[#1f3350]">
          網站使用與圖表判讀說明
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[#475569]">
          本平台整合教育部「大學校院校務資訊公開平台」公開報表，協助東海大學主管與同仁快速檢視本校在全國及各比較基準群體中的位置，所有數據皆直接於瀏覽器即時解壓與查詢原始資料檔。
        </p>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-[#f0ede6] bg-[#faf9f6] p-4">
            <h3 className="font-serif-tc text-sm font-bold text-[#1f3350]">色彩標示規範</h3>
            <ul className="mt-2.5 space-y-2 text-[14.5px] text-[#475569]">
              <li className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm bg-[#e07a2e]" />
                <span>橘色固定代表「東海大學（代碼 1001）」</span>
              </li>
              <li className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm bg-[#2f80ed]" />
                <span>藍色代表所選「比較對象」之各校或中位數</span>
              </li>
              <li className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm bg-[#c9a54c]" />
                <span>金色用於選取焦點學校與關鍵標記</span>
              </li>
            </ul>
          </div>

          <div className="rounded-xl border border-[#f0ede6] bg-[#faf9f6] p-4">
            <h3 className="font-serif-tc text-sm font-bold text-[#1f3350]">統計彙整原則</h3>
            <ul className="mt-2.5 space-y-2 text-[14.5px] text-[#475569] leading-relaxed">
              <li>人數、經費等計數欄位，同校跨系所或學制會自動加總。</li>
              <li>比率、百分比或平均數欄位，不會直接加總，維持比率意義。</li>
              <li>若指標有全校／學制／系所不同層級，可由標題下方按鈕切換。</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-[#e5e1d8] bg-white p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
        <h3 className="font-serif-tc text-lg font-bold text-[#1f3350]">五種圖表與 3D 空間視圖</h3>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-[14.5px]">
            <thead>
              <tr className="border-b border-[#e5e1d8] text-[#1f3350]">
                <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">圖表分頁</th>
                <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">圖表類型</th>
                <th className="py-2.5 font-semibold">適用情境</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0ede6] text-[#475569]">
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">排名</td>
                <td className="py-2.5 pr-4">橫條圖／點圖</td>
                <td className="py-2.5">單一年度各校比較；數值集中於高區間時自動改用點圖（橫軸不從 0 開始）。</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">趨勢</td>
                <td className="py-2.5 pr-4">折線圖</td>
                <td className="py-2.5">具備 2 個以上年度時啟用，比較東海與同儕學校中位數變化。</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">分布</td>
                <td className="py-2.5 pr-4">直方圖</td>
                <td className="py-2.5">顯示各校落點分布與東海所在區間，標題直接計算高於多少比例的學校。</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">組成</td>
                <td className="py-2.5 pr-4">環圈圖</td>
                <td className="py-2.5">報表內含細項分類（如休學原因各項）或學制、性別拆分時啟用。</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">關係</td>
                <td className="py-2.5 pr-4">散布圖</td>
                <td className="py-2.5">同張表有兩個以上數值欄位時啟用，標出趨勢線與相關係數 r。</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-semibold text-[#1f3350]">3D 空間</td>
                <td className="py-2.5 pr-4">互動式 3D 舞台</td>
                <td className="py-2.5">以立體柱狀座標檢視全體比較學校與東海定位，支援全螢幕檢視與滑鼠旋轉。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-[#e5e1d8] bg-white p-6 shadow-[0_2px_12px_rgba(31,51,80,0.04)]">
        <h3 className="font-serif-tc text-lg font-bold text-[#1f3350]">比較對象定義與資料掛載</h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 text-[14.5px] text-[#475569]">
          {PEER_GROUP_OPTIONS.map((opt) => (
            <div
              key={opt.key}
              className="rounded-lg border border-[#f0ede6] bg-[#faf9f6] px-3 py-2"
            >
              <span className="font-semibold text-[#1f3350]">{opt.label}：</span>
              <span>{opt.description}</span>
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-col gap-3 rounded-xl border border-[#e5e1d8] bg-[#faf9f6] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-[14.5px] text-[#475569] tabular-nums">
            <div className="font-semibold text-[#1f3350]">
              資料讀取狀態：
              {dataStatus === 'ready'
                ? `已載入 ${tableCount} 張報表目錄、${schoolCount} 所學校清單`
                : '尚未完成遠端資料載入'}
            </div>
            <div className="mt-0.5 text-[#64748b]">
              資料來源網址：https://chen-pj.github.io/udata-qa/data/（支援瀏覽器即時解壓 .arrow.gz 與 DuckDB SQL 查詢）
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#1f3350] bg-[#1f3350] px-3.5 py-2 text-[14.5px] font-medium text-white hover:bg-[#17283f] whitespace-nowrap shrink-0">
            <FolderOpen className="h-3.5 w-3.5" />
            選擇本機 data 資料夾
            <input
              type="file"
              className="hidden"
              webkitdirectory=""
              multiple
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onSelectLocalFolder(e.target.files);
                }
              }}
            />
          </label>
        </div>
      </section>
    </div>
  );
};
