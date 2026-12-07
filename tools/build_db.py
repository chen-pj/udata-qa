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
# 一律當文字的欄位：代碼類、網址、電話，以及值看起來是數字但其實是分類的欄位（學期 1／2）。
# 其餘欄位只要 95% 以上的值能轉成數字，就當數字欄。
TEXT_HINT = re.compile(r"代碼|網址|電話|郵遞區號|統一編號|^學期$|^性別$|^學制班別")
# 這些欄位不列出全部值（學校、系所名稱由 AI 用 LIKE 模糊比對）
NO_LIST = re.compile(r"代碼|學校名稱|系所名稱|網址|姓名")
TIME_COLS = ["學年度", "年度", "會計年度", "查核年度", "評鑑年度"]
DIM_MAX = 60  # 文字欄不同值在此數量內，就把全部值列進目錄


REGION = {"北部": "臺北市 新北市 基隆市 桃園市 新竹市 新竹縣 宜蘭縣", "中部": "苗栗縣 臺中市 彰化縣 南投縣 雲林縣",
          "南部": "嘉義市 嘉義縣 臺南市 高雄市 屏東縣", "東部": "花蓮縣 臺東縣", "離島": "澎湖縣 金門縣 連江縣"}
REGION_OF = {c: r for r, cs in REGION.items() for c in cs.split()}
# 校7～9 只有私校縣市；公立學校與少數停辦學校在這裡補（依學校所在地）
COUNTY_FIX = {
    "臺北市": "0001 0003 0004 0016 0022 0025 0028 0037 0046 0051 0144 1197 3001 3102",
    "新北市": "0017 0029 1179", "基隆市": "0012 1187", "桃園市": "0008 0044", "新竹市": "0002 0007 0038",
    "宜蘭縣": "0031", "苗栗縣": "0032", "臺中市": "0006 0039 0043 0049 0050", "彰化縣": "0015",
    "南投縣": "0021", "雲林縣": "0023 0033", "嘉義市": "0018", "嘉義縣": "0013",
    "臺南市": "0005 0035 0036 0221", "高雄市": "0009 0014 0019 0026 0027 0034 0047 0053 1184",
    "屏東縣": "0024 0040 0052", "花蓮縣": "0020", "臺東縣": "0030 0222", "澎湖縣": "0042", "金門縣": "0048",
}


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


def short_name(c):
    """把夾公式、代號的長欄名縮短，方便 AI 照抄。例：
    當學年度新生註冊率(%)D=〔(C+E)/(A-B+E)〕＊100％ → 新生註冊率(%)
    當學年度總量內核定新生招生名額(A) → 總量內核定新生招生名額"""
    n = re.sub(r"[A-Z]?\s*=.*$", "", c)              # 去掉「D=…」公式
    n = re.sub(r"\s*\([A-Z]\)\s*", "", n)            # 去掉 (A)(B) 代號
    n = re.sub(r"^當學年度", "", n)
    n = n.replace("％", "%").strip()
    return n or c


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

    catalog, schools, problems, county = [], {}, [], {}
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
        orig = [clean_name(c) for c in df.columns]
        short = [short_name(c) for c in orig]
        if len(set(short)) != len(short):  # 縮短後撞名就維持原欄名
            short = orig
        df.columns = short
        orig_of = dict(zip(short, orig))
        df = df.apply(lambda s: s.str.strip())
        df = df.mask(df.isin(MISSING))
        df = df.dropna(how="all")
        if "學校名稱" in df.columns:  # 去掉表尾說明列；「輔仁大學學校財團法人輔仁大學」這類全名改成簡稱
            df = df[df["學校名稱"].notna()]
        if "學校統計處代碼" in df.columns:  # 少數報表的代碼被存成數字，前面的 0 不見了（例：退學 1 → 0001）
            df["學校統計處代碼"] = df["學校統計處代碼"].map(
                lambda x: x.zfill(4) if isinstance(x, str) and x.isdigit() and len(x) < 4 else x)
        if "學校名稱" in df.columns:
            df["學校名稱"] = df["學校名稱"].str.replace(r"^.+?學校財團法人", "", regex=True)

        cols = []
        for c in df.columns:
            s = df[c]
            nonnull = s.dropna()
            info = dict(name=c)
            if orig_of[c] != c:
                info["orig"] = orig_of[c]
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

        if {"學校統計處代碼", "縣市別"} <= set(df.columns):  # 校7、校8、校9 有學校所在縣市
            sub = df.sort_values(time_col) if time_col else df
            for code, cty in zip(sub["學校統計處代碼"], sub["縣市別"]):
                if isinstance(cty, str) and cty:
                    county[code] = cty.replace("台", "臺")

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
    for cty, codes in COUNTY_FIX.items():
        for code in codes.split():
            county.setdefault(code, cty)
    for code, s in schools.items():
        if s.get("設立別") == "國立":
            s["設立別"] = "公立"
        s["縣市"] = county.get(code)
        s["區域"] = REGION_OF.get(county.get(code))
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
