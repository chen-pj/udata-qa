#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""下載教育部「大學校院校務資訊公開平台」全部報表的 CSV 到 data/raw/。

做法：逐一讀取 6 個類別頁（學生類、教職類、研究類、校務類、財務類、校務評鑑），
找出每列報表的 CSV 下載連結與明細頁代號，下載後寫 data/raw/manifest.json。
只用標準函式庫，可用 python -I 執行。

用法：
  python tools/fetch_all.py            # 全部下載
  python tools/fetch_all.py --list     # 只列出清單，不下載
  python tools/fetch_all.py --only 學1-1 --only 教1-1
"""
import argparse
import datetime
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
SITE = "https://udb.moe.edu.tw"
CATEGORIES = ["學生類", "教職類", "研究類", "校務類", "財務類", "校務評鑑"]
UA = {"User-Agent": "Mozilla/5.0 (THU-IR udata-qa; +https://github.com/chen-pj/udata-qa)"}

HREF_RE = re.compile(r"""href\s*=\s*["']([^"']+)["']""", re.I)
CODE_RE = re.compile(r"^([學教研校財評]\d+(?:-\d+)?)\.?\s*")


def get(url, tries=4, deadline=300):
    # 平台偶爾會很慢地一點一點回傳，單靠 socket timeout 會卡很久；整個檔案超過 deadline 秒就重來
    for i in range(tries):
        try:
            start = time.time()
            buf = bytearray()
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                while True:
                    chunk = r.read(65536)
                    if not chunk:
                        return bytes(buf)
                    buf += chunk
                    if time.time() - start > deadline:
                        raise TimeoutError("超過 %d 秒仍未下載完" % deadline)
        except Exception as e:  # noqa: BLE001
            if i == tries - 1:
                raise
            print("  重試（%s）：%s" % (e, url), flush=True)
            time.sleep(5 * (i + 1))


def abs_url(href):
    href = html.unescape(href)
    url = href if href.startswith("http") else urllib.parse.urljoin(SITE + "/", href)
    # 平台連結直接放中文檔名，要先編碼；已編碼的 %XX 保留不動
    return urllib.parse.quote(url, safe=":/?=&%#;,+@")


def parse_category(cat):
    """回傳該類別所有報表：title、code、slug、csv_url、folder。"""
    page = get(SITE + "/udata/DetailReportList/" + urllib.parse.quote(cat)).decode("utf-8", "replace")
    # 依連結在頁面上的順序掃描：每列是「報表名稱(明細頁) → xlsx → ods → csv」，
    # 遇到 csv 時配對最近一次出現的明細頁連結。不依賴 <tr> 結構，頁面改成 div 也能用。
    out, last_detail, seen = [], "", set()
    for h in (abs_url(x) for x in HREF_RE.findall(page)):
        if h.rstrip("/").endswith("/Index"):
            last_detail = h
            continue
        if "static_file" not in h or not urllib.parse.unquote(h).lower().endswith(".csv") or h in seen:
            continue
        seen.add(h)
        title = urllib.parse.unquote(h.rsplit("/", 1)[1])[:-4]
        slug = last_detail.rstrip("/").split("/")[-2] if last_detail else ""
        folder = urllib.parse.unquote(h).split("/static_file/")[1].split("/")[0]
        m = CODE_RE.match(title)
        out.append(dict(category=cat, code=m.group(1) if m else "", title=title, slug=slug,
                        folder=folder, csv_url=h, detail_url=last_detail))
        last_detail = ""
    return out


def table_id(rep, used):
    """給 SQL 用的英文表名：明細頁代號轉小寫底線；沒有代號就用報表代號。"""
    s = rep["slug"] or rep["code"].translate(str.maketrans("學教研校財評-", "steruav_"))
    s = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", s).lower()
    s = re.sub(r"[^a-z0-9_]", "_", s).strip("_") or "t"
    if s[0].isdigit():
        s = "t_" + s
    base, i = s, 2
    while s in used:
        s, i = "%s_%d" % (base, i), i + 1
    used.add(s)
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true", help="只列清單不下載")
    ap.add_argument("--only", action="append", default=[], help="只下載指定報表代號，可重複")
    a = ap.parse_args()

    reports, used = [], set()
    for cat in CATEGORIES:
        reps = parse_category(cat)
        print("%s：%d 份" % (cat, len(reps)), flush=True)
        if not reps:
            sys.exit("[錯誤] %s 找不到任何 CSV 連結，平台頁面可能改版，請檢查 parse_category()" % cat)
        for r in reps:
            r["id"] = table_id(r, used)
        reports += reps
    print("合計 %d 份" % len(reports))
    if a.list:
        for r in reports:
            print("%-8s %-40s %s  [%s]" % (r["code"], r["id"], r["title"], r["folder"]))
        return

    todo = [r for r in reports if not a.only or r["code"] in a.only]
    os.makedirs(RAW, exist_ok=True)
    man_path = os.path.join(RAW, "manifest.json")
    old = {}
    if os.path.exists(man_path):
        with open(man_path, encoding="utf-8") as f:
            old = {r["id"]: r for r in json.load(f)["reports"]}

    failed = []
    for r in todo:
        dest = os.path.join(RAW, r["id"] + ".csv")
        try:
            b = get(r["csv_url"])
        except Exception as e:  # noqa: BLE001
            print("[下載失敗] %s %s：%s" % (r["code"], r["title"], e), flush=True)
            failed.append(r["code"] or r["title"])
            if r["id"] in old:
                r.update({k: old[r["id"]][k] for k in ("sha256", "bytes", "downloaded_at") if k in old[r["id"]]})
            continue
        with open(dest + ".part", "wb") as f:
            f.write(b)
        os.replace(dest + ".part", dest)
        r["sha256"] = hashlib.sha256(b).hexdigest()
        r["bytes"] = len(b)
        r["downloaded_at"] = datetime.datetime.now().isoformat(timespec="seconds")
        changed = old.get(r["id"], {}).get("sha256") != r["sha256"]
        print("%-8s %9d 位元組 %s" % (r["code"], len(b), "（有更新）" if changed else ""), flush=True)
        time.sleep(0.5)  # 對教育部主機客氣一點

    if a.only:  # 部分下載：其他報表沿用舊紀錄
        keep = {r["id"] for r in todo}
        reports = [r if r["id"] in keep else {**r, **{k: old.get(r["id"], {}).get(k) for k in ("sha256", "bytes", "downloaded_at")}}
                   for r in reports]
    with open(man_path, "w", encoding="utf-8") as f:
        json.dump(dict(source=SITE + "/udata/ReportCategories",
                       fetched_at=datetime.datetime.now().isoformat(timespec="seconds"),
                       reports=reports), f, ensure_ascii=False, indent=1)
    print("清單：%s" % os.path.relpath(man_path, ROOT))
    if failed:
        print("[提醒] 下載失敗 %d 份：%s" % (len(failed), "、".join(failed)))
        if len(failed) > len(todo) // 2:
            sys.exit(1)


if __name__ == "__main__":
    main()
