#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 data/raw/*.csv 整理成網頁查詢用的 Parquet 檔與資料目錄。

輸出：
  data/tables/<表名>.arrow.gz   每份報表一個檔（Arrow IPC 格式再 gzip；數字欄轉成數值，代碼欄維持文字）
                                網頁用瀏覽器內建的 gzip 解壓，再直接載入 DuckDB，不需要額外下載擴充套件
  data/catalog.json             資料目錄：表名、報表代號、標題、層級、年度、欄位與常見值（給 AI 判斷要查哪張表）
  data/schools.json             學校清單（代碼、名稱、設立別、學校類別）

需要套件：pip install pandas pyarrow
"""
import gzip
import json
import os
import re
import sys

import pandas as pd
import pyarrow as pa

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "data", "tables")
EXT = ".arrow.gz"
MISSING = {"", "...", "…", "-", "—", "－", "NA", "N/A", "nan", "NaN", "null", "*", "x", "X"}
# 欄名含這些字的一律當文字（代碼、名稱、分類）
TEXT_HINT = re.compile(r"代碼|名稱|學制|班別|類別|設立別|性別|學期|國家|地區|網址|備註|說明|日間|進修|"
                       r"姓名|職稱|任期|結果|等級|燈號|語言|領域|學門|縣市|身分|類型|職級|學位|狀態|期間|項目")
# 這些欄位不列出全部值（學校、系所名稱由 AI 用 LIKE 模糊比對）
NO_LIST = re.compile(r"代碼|學校名稱|系所名稱|網址|姓名")
TIME_COLS = ["學年度", "年度", "會計年度", "查核年度", "評鑑年度"]
DIM_MAX = 60  # 文字欄不同值在此數量內，就把全部值列進目錄


def read_csv(path):
    for enc in ("utf-8-sig", "cp950", "big5"):
        try:
            return pd.read_csv(path, dtype=str, keep_default_na=False, na_values=[], encoding=enc)
        except UnicodeDecodeError:
            continue
    raise ValueError("無法判斷編碼：%s" % path)


def clean_name(c):
    c = str(c).replace("\n", "").replace("\r", "").strip()
    return c.replace("（", "(").replace("）", ")").replace("　", "")


def to_number(s):
    t = s.str.replace(",", "", regex=False).str.replace("%", "", regex=False).str.replace("％", "", regex=False).str.strip()
    return pd.to_numeric(t, errors="coerce")


def write_arrow(df, path):
    """存成 Arrow IPC stream 再 gzip；mtime=0 讓內容沒變時檔案也完全相同（git 不會誤判有更新）。"""
    table = pa.Table.from_pandas(df, preserve_index=False)
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as w:
        w.write_table(table)
    with open(path, "wb") as f, gzip.GzipFile(fileobj=f, mode="wb", compresslevel=9, mtime=0) as gz:
        gz.write(sink.getvalue().to_pybytes())


def level_of(title):
    if "「系(所)」" in title:
        return "系所"
    if "「校(含學制班別)」" in title:
        return "校(含學制班別)"
    if "「學院」" in title:
        return "學院"
    if "「校" in title:
        return "校"
    return "其他"


def main():
    man_path = os.path.join(RAW, "manifest.json")
    if not os.path.exists(man_path):
        sys.exit("找不到 data/raw/manifest.json，請先執行 tools/fetch_all.py")
    with open(man_path, encoding="utf-8") as f:
        manifest = json.load(f)
    os.makedirs(OUT, exist_ok=True)

    catalog, schools, problems = [], {}, []
    for rep in manifest["reports"]:
        path = os.path.join(RAW, rep["id"] + ".csv")
        if not os.path.exists(path):
            problems.append("%s 沒有 CSV" % rep["code"])
            continue
        try:
            df = read_csv(path)
        except Exception as e:  # noqa: BLE001
            problems.append("%s 讀取失敗：%s" % (rep["code"], e))
            continue
        df.columns = [clean_name(c) for c in df.columns]
        df = df.apply(lambda s: s.str.strip())
        df = df.mask(df.isin(MISSING))
        df = df.dropna(how="all")
        if "學校名稱" in df.columns:  # 去掉表尾說明列
            df = df[df["學校名稱"].notna()]

        cols = []
        for c in df.columns:
            s = df[c]
            nonnull = s.dropna()
            info = dict(name=c)
            num = to_number(nonnull) if len(nonnull) else nonnull
            numeric_ok = len(nonnull) > 0 and num.notna().mean() >= 0.95
            if c in TIME_COLS and numeric_ok:
                df[c] = to_number(s).astype("Int64")
                info["type"] = "整數(時間)"
            elif numeric_ok and not TEXT_HINT.search(c):
                v = to_number(s)
                if (v.dropna() % 1 == 0).all():
                    df[c] = v.astype("Int64")
                    info["type"] = "整數"
                else:
                    df[c] = v.astype("float64")
                    info["type"] = "小數"
                if "%" in "".join(nonnull.head(50)) or "率" in c or "比率" in c:
                    info["unit"] = "%" if "%" in "".join(nonnull.head(50)) or "(%)" in c else "比率"
            else:
                info["type"] = "文字"
                vc = nonnull.value_counts()
                if len(vc) <= DIM_MAX and not NO_LIST.search(c):
                    info["values"] = vc.index.tolist()
                else:
                    info["n_distinct"] = int(len(vc))
                    info["examples"] = vc.index[:5].tolist()
            cols.append(info)

        time_col = next((c for c in TIME_COLS if c in df.columns), None)
        years = sorted(int(y) for y in df[time_col].dropna().unique()) if time_col else []
        write_arrow(df, os.path.join(OUT, rep["id"] + EXT))

        if {"學校統計處代碼", "學校名稱"} <= set(df.columns):
            sub = df.sort_values(time_col) if time_col else df
            for _, r in sub.drop_duplicates("學校統計處代碼", keep="last").iterrows():
                schools[r["學校統計處代碼"]] = dict(code=r["學校統計處代碼"], name=r["學校名稱"],
                                               設立別=r.get("設立別"), 學校類別=r.get("學校類別"))

        catalog.append(dict(id=rep["id"], code=rep["code"], title=rep["title"], category=rep["category"],
                            level=level_of(rep["title"]), time_col=time_col, years=years, rows=int(len(df)),
                            detail_url=rep.get("detail_url", ""), columns=cols))
        print("%-8s %-38s %6d 列 %3d 欄 年度 %s" % (rep["code"], rep["id"], len(df), len(cols),
                                                 "%s~%s" % (years[0], years[-1]) if years else "-"), flush=True)

    # 移除已不在清單的舊檔
    keep = {c["id"] + EXT for c in catalog}
    for fn in os.listdir(OUT):
        if fn.endswith(EXT) and fn not in keep:
            os.remove(os.path.join(OUT, fn))

    with open(os.path.join(ROOT, "data", "catalog.json"), "w", encoding="utf-8") as f:
        json.dump(dict(source=manifest["source"], fetched_at=manifest["fetched_at"], tables=catalog),
                  f, ensure_ascii=False, indent=1)
    with open(os.path.join(ROOT, "data", "schools.json"), "w", encoding="utf-8") as f:
        json.dump(sorted(schools.values(), key=lambda x: x["code"]), f, ensure_ascii=False, indent=1)
    size = sum(os.path.getsize(os.path.join(OUT, x)) for x in os.listdir(OUT)) / 1048576
    print("完成：%d 張表，%d 所學校，資料檔共 %.1f MB" % (len(catalog), len(schools), size))
    if problems:
        print("[提醒] " + "；".join(problems))
        if len(problems) > len(manifest["reports"]) // 2:
            sys.exit(1)


if __name__ == "__main__":
    main()
