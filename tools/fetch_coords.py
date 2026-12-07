"""從 Wikidata 取得各大專校院的經緯度，存成 data/school_coords.json（地圖光點用）。

學校位置幾乎不會變，所以不放在每月排程；有新學校或想重抓時，到 Actions 手動執行「更新學校座標」。
找不到的學校，網頁會放在所在縣市的中心附近。
"""
import json
import os
import re
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "udata-qa/1.0 (https://github.com/chen-pj/udata-qa)", "Accept": "application/sparql-results+json"}

# 位於臺灣、屬於「高等教育機構」（含子類別）且有座標的項目
QUERY = """
SELECT ?item ?label ?alt ?coord WHERE {
  ?item wdt:P17 wd:Q865 ; wdt:P625 ?coord ; wdt:P31/wdt:P279* wd:Q38723 .
  ?item rdfs:label ?label . FILTER(LANG(?label) IN ("zh-tw","zh-hant","zh"))
  OPTIONAL { ?item skos:altLabel ?alt . FILTER(LANG(?alt) IN ("zh-tw","zh-hant","zh")) }
}
"""


def norm(s):
    s = s.replace("台", "臺").replace(" ", "")
    s = re.sub(r"^.+?學校財團法人", "", s)
    return s


def main():
    url = "https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": QUERY, "format": "json"})
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        rows = json.load(r)["results"]["bindings"]
    names = {}
    for b in rows:
        m = re.match(r"Point\(([-\d.]+) ([-\d.]+)\)", b["coord"]["value"])
        if not m:
            continue
        lon, lat = float(m.group(1)), float(m.group(2))
        if not (118 < lon < 123 and 21.5 < lat < 26.5):
            continue
        for k in ("label", "alt"):
            if k in b:
                names.setdefault(norm(b[k]["value"]), (lon, lat))

    schools = json.load(open(os.path.join(ROOT, "data", "schools.json"), encoding="utf-8"))
    out, miss = {}, []
    for s in schools:
        n = norm(s["name"])
        hit = names.get(n) or names.get(n.replace("國立", "")) or names.get("國立" + n)
        if hit:
            out[s["code"]] = [round(hit[0], 4), round(hit[1], 4)]
        else:
            miss.append(s["name"])
    with open(os.path.join(ROOT, "data", "school_coords.json"), "w", encoding="utf-8") as f:
        json.dump(dict(source="Wikidata（CC0）", coords=out), f, ensure_ascii=False, indent=0)
    print("Wikidata 候選 %d 筆；對到 %d 校，找不到 %d 校：" % (len(names), len(out), len(miss)))
    print("、".join(miss))


if __name__ == "__main__":
    main()
