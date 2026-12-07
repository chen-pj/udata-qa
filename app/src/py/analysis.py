"""統計分析（在瀏覽器內由 Pyodide 執行，也可在一般 Python 執行）。

入口：run(payload_json: str) -> str（JSON）
payload = {
  "kind": "trend" | "diff" | "corr" | "reg",
  "rows": [{"c": 學校代碼, "n": 校名, "y": 學年度(整數), "g": {"設立別":..,"區域":..,"學校類別":..}, "v": {欄位: 數值}}],
  "focus": 本校代碼, "params": {...}
}
所有結果都只描述「公開資料裡的統計關係」，不做因果推論。
"""
import json
import math
import warnings

import numpy as np
import pandas as pd
from scipy import stats

warnings.filterwarnings("ignore")


# ---------- 小工具 ----------
def _f(x):
    """轉成能放進 JSON 的數字（NaN／inf → None）。"""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def _p(p):
    p = _f(p)
    if p is None:
        return "—"
    return "< 0.001" if p < 0.001 else f"{p:.3f}"


def _sig(p, alpha=0.05):
    p = _f(p)
    if p is None:
        return "無法判斷"
    return f"達統計顯著（p {('< 0.001' if p < 0.001 else '= ' + format(p, '.3f'))}）" if p < alpha else f"未達統計顯著（p = {p:.3f}）"


def _num(x, d=2):
    x = _f(x)
    return "—" if x is None else f"{x:,.{d}f}"


def _frame(rows, cols):
    recs = []
    for r in rows:
        d = {"code": r["c"], "name": r["n"], "year": int(r["y"])}
        d.update(r.get("g", {}))
        for c in cols:
            d[c] = r.get("v", {}).get(c)
        recs.append(d)
    df = pd.DataFrame(recs)
    for c in cols:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return df


def _short(n):
    return n.split("學校財團法人")[-1].replace("國立", "", 1) if n else n


# ---------- 趨勢分析 ----------
def _trend_stats(years, vals):
    years = np.asarray(years, dtype=float)
    vals = np.asarray(vals, dtype=float)
    ok = np.isfinite(years) & np.isfinite(vals)
    years, vals = years[ok], vals[ok]
    if len(years) < 4:
        return None
    lr = stats.linregress(years, vals)
    tau = stats.kendalltau(years, vals)
    return {
        "n": int(len(years)),
        "slope": _f(lr.slope),
        "slope_se": _f(lr.stderr),
        "intercept": _f(lr.intercept),
        "r2": _f(lr.rvalue ** 2),
        "p": _f(lr.pvalue),
        "tau": _f(tau.statistic),
        "tau_p": _f(tau.pvalue),
        "years": [int(y) for y in years],
        "vals": [_f(v) for v in vals],
    }


def trend(df, col, focus, unit):
    peers = df[df.code != focus]
    out = {"title": f"{col}：近年趨勢", "bullets": [], "tables": [], "chart": None, "notes": []}
    me = df[df.code == focus].dropna(subset=[col]).sort_values("year")
    avg = peers.groupby("year")[col].mean().dropna().sort_index()
    ts_me = _trend_stats(me.year, me[col]) if len(me) else None
    ts_avg = _trend_stats(avg.index, avg.values) if len(avg) else None

    series = []
    for label, ts in (("本校", ts_me), ("同類學校平均", ts_avg)):
        if ts:
            fit = [_f(ts["intercept"] + ts["slope"] * y) for y in ts["years"]]
            series.append({"name": label, "years": ts["years"], "values": ts["vals"], "fit": fit})
    out["chart"] = {"type": "trend", "series": series, "unit": unit}

    rows = []
    for label, ts in (("本校", ts_me), ("同類學校平均", ts_avg)):
        if ts:
            rows.append([label, ts["n"], _num(ts["slope"], 3), _p(ts["p"]), _num(ts["r2"], 3), _num(ts["tau"], 2), _p(ts["tau_p"])])
    out["tables"].append({"title": "線性趨勢與 Mann-Kendall 檢定", "head": ["對象", "年數", "每年變化", "p 值（線性）", "R²", "Kendall τ", "p 值（τ）"], "rows": rows})

    if ts_me:
        direction = "上升" if ts_me["slope"] > 0 else "下降"
        out["bullets"].append(
            f"本校每年平均{direction} {_num(abs(ts_me['slope']), 3)}{unit}，這個趨勢{_sig(ts_me['p'])}；以 {ts_me['n']} 個年度估計，樣本很少，結論要保守。"
        )
    else:
        out["bullets"].append("本校的有效年度少於 4 年，無法估計趨勢。")
    if ts_me and ts_avg:
        diff = ts_me["slope"] - ts_avg["slope"]
        out["bullets"].append(
            f"同類學校平均每年{'上升' if ts_avg['slope'] > 0 else '下降'} {_num(abs(ts_avg['slope']), 3)}{unit}；本校比同類平均每年{'多' if diff > 0 else '少'}變化 {_num(abs(diff), 3)}{unit}。"
        )

    # 本校斜率在所有學校斜率中的位置
    slopes = []
    for code, g in peers.groupby("code"):
        g = g.dropna(subset=[col])
        t = _trend_stats(g.year, g[col]) if len(g) else None
        if t:
            slopes.append(t["slope"])
    if ts_me and len(slopes) >= 5:
        pct = float(np.mean(np.asarray(slopes) < ts_me["slope"]) * 100)
        out["bullets"].append(f"在 {len(slopes)} 所同類學校的每年變化量中，本校高於 {pct:.0f}% 的學校（中位數 {_num(float(np.median(slopes)), 3)}{unit}）。")
        out["chart"]["slopes"] = [_f(s) for s in slopes]
        out["chart"]["my_slope"] = ts_me["slope"]
    out["notes"].append("趨勢以年度為自變數做簡單線性迴歸，並用 Mann-Kendall（Kendall τ）檢查單調趨勢；年度只有 5～10 筆時，檢定力很低。")
    return out


# ---------- 差異分析 ----------
def _cohen_d(a, b):
    na, nb = len(a), len(b)
    sp = math.sqrt(((na - 1) * np.var(a, ddof=1) + (nb - 1) * np.var(b, ddof=1)) / (na + nb - 2))
    return (np.mean(a) - np.mean(b)) / sp if sp > 0 else float("nan")


def diff(df, col, focus, unit, params):
    mode = params.get("mode", "group")
    out = {"title": "", "bullets": [], "tables": [], "chart": None, "notes": []}

    if mode == "years":
        ya, yb = int(params["yearA"]), int(params["yearB"])
        a = df[df.year == ya].set_index("code")[col]
        b = df[df.year == yb].set_index("code")[col]
        j = pd.concat([a.rename("a"), b.rename("b")], axis=1).dropna()
        out["title"] = f"{col}：{ya} → {yb} 學年度的變化（同一批學校）"
        if len(j) < 5:
            out["bullets"].append("兩個年度都有資料的學校不足 5 所，無法檢定。")
            return out
        d = j.b - j.a
        t = stats.ttest_rel(j.b, j.a)
        try:
            w = stats.wilcoxon(d)
            wp = _f(w.pvalue)
        except ValueError:
            wp = None
        ci = stats.t.interval(0.95, len(d) - 1, loc=d.mean(), scale=stats.sem(d))
        dz = d.mean() / d.std(ddof=1) if d.std(ddof=1) > 0 else float("nan")
        out["tables"].append({
            "title": "配對檢定", "head": ["學校數", "平均變化", "95% 信賴區間", "配對 t 檢定 p", "Wilcoxon p", "Cohen dz", "上升的學校比例"],
            "rows": [[len(d), _num(d.mean(), 3), f"{_num(ci[0], 3)} ~ {_num(ci[1], 3)}", _p(t.pvalue), _p(wp), _num(dz, 2), f"{(d > 0).mean() * 100:.0f}%"]],
        })
        out["bullets"].append(f"{len(j)} 所學校平均{'上升' if d.mean() > 0 else '下降'} {_num(abs(d.mean()), 3)}{unit}，這個變化{_sig(t.pvalue)}。")
        if focus in d.index:
            pct = float((d < d[focus]).mean() * 100)
            out["bullets"].append(f"本校變化 {_num(d[focus], 3)}{unit}，高於 {pct:.0f}% 的學校。")
        out["chart"] = {"type": "hist", "values": [_f(x) for x in d.values], "mine": _f(d.get(focus)), "unit": unit, "label": "各校變化量"}
        out["notes"].append("同一所學校前後兩年用配對檢定；Wilcoxon 不假設常態，兩者結論不同時以 Wilcoxon 為主。")
        return out

    key = params.get("by", "設立別")
    year = params.get("year")
    d = df[df.year == int(year)] if year else df.groupby(["code", "name"] + [key], as_index=False)[col].mean()
    d = d.dropna(subset=[col, key])
    groups = {k: g[col].values.astype(float) for k, g in d.groupby(key) if len(g) >= 2}
    out["title"] = f"{col}：依「{key}」分組比較" + (f"（{year} 學年度）" if year else "（歷年平均）")
    if len(groups) < 2:
        out["bullets"].append("符合條件的組別少於 2 組（每組至少要有 2 所學校），無法比較。")
        return out
    rows = []
    for k, v in groups.items():
        rows.append([k, len(v), _num(v.mean(), 2), _num(v.std(ddof=1), 2), _num(np.median(v), 2)])
    out["tables"].append({"title": "各組描述統計", "head": [key, "學校數", "平均", "標準差", "中位數"], "rows": rows})
    names = list(groups)
    vals = [groups[k] for k in names]
    if len(names) == 2:
        a, b = vals
        t = stats.ttest_ind(a, b, equal_var=False)
        u = stats.mannwhitneyu(a, b, alternative="two-sided")
        dd = _cohen_d(a, b)
        se = math.sqrt(np.var(a, ddof=1) / len(a) + np.var(b, ddof=1) / len(b))
        md = a.mean() - b.mean()
        out["tables"].append({
            "title": "兩組檢定", "head": ["比較", "平均差", "Welch t 檢定 p", "Mann-Whitney p", "Cohen d"],
            "rows": [[f"{names[0]} − {names[1]}", f"{_num(md, 3)}（±{_num(1.96 * se, 3)}）", _p(t.pvalue), _p(u.pvalue), _num(dd, 2)]],
        })
        mag = abs(dd)
        size = "很小" if mag < 0.2 else "小" if mag < 0.5 else "中等" if mag < 0.8 else "大"
        out["bullets"].append(f"{names[0]}平均比{names[1]}{'高' if md > 0 else '低'} {_num(abs(md), 3)}{unit}，差異{_sig(t.pvalue)}，效果量{size}（|d| = {_num(mag, 2)}）。")
        if (t.pvalue < 0.05) != (u.pvalue < 0.05):
            out["bullets"].append("t 檢定與 Mann-Whitney 的結論不一致，通常代表分布偏斜或有極端值，建議看圖。")
    else:
        f = stats.f_oneway(*vals)
        k = stats.kruskal(*vals)
        allv = np.concatenate(vals)
        ssb = sum(len(v) * (v.mean() - allv.mean()) ** 2 for v in vals)
        sst = ((allv - allv.mean()) ** 2).sum()
        eta = ssb / sst if sst > 0 else float("nan")
        out["tables"].append({
            "title": f"{len(names)} 組檢定", "head": ["ANOVA p", "Kruskal-Wallis p", "η²（解釋比例）"],
            "rows": [[_p(f.pvalue), _p(k.pvalue), _num(eta, 3)]],
        })
        out["bullets"].append(f"{len(names)} 組平均{_sig(f.pvalue).replace('達統計顯著', '有統計顯著差異').replace('未達統計顯著', '沒有統計顯著差異')}，組別大約解釋了 {_num(eta * 100, 1)}% 的學校間差異。")
        if f.pvalue < 0.05:
            # 事後比較：兩兩 Welch t 並用 Bonferroni 調整
            pairs = []
            m = len(names) * (len(names) - 1) // 2
            for i in range(len(names)):
                for j in range(i + 1, len(names)):
                    tt = stats.ttest_ind(vals[i], vals[j], equal_var=False)
                    pairs.append([f"{names[i]} vs {names[j]}", _num(vals[i].mean() - vals[j].mean(), 3), _p(min(1.0, tt.pvalue * m))])
            out["tables"].append({"title": "兩兩比較（Welch t，Bonferroni 調整後 p）", "head": ["比較", "平均差", "調整後 p"], "rows": pairs})
    me_row = d[d.code == focus]
    my = {"group": None, "value": None}
    if len(me_row):
        my = {"group": str(me_row.iloc[0][key]), "value": _f(me_row.iloc[0][col])}
        if my["group"] in groups:
            g = groups[my["group"]]
            z = (my["value"] - g.mean()) / g.std(ddof=1) if g.std(ddof=1) > 0 else float("nan")
            out["bullets"].append(f"本校屬於「{my['group']}」，數值 {_num(my['value'], 2)}{unit}，在該組中的 z 分數為 {_num(z, 2)}（0 代表剛好在平均）。")
    out["chart"] = {"type": "groups", "groups": [{"name": k, "values": [_f(x) for x in groups[k]]} for k in names], "mine": my, "unit": unit}
    out["notes"].append("每組至少 2 所學校才納入；樣本是「全部學校」而不是隨機抽樣，p 值要當作描述差異大小的參考，不是對母體的推論。")
    return out


# ---------- 相關 ----------
def corr(df, x, y, focus, unit_x, unit_y, year):
    d = df[df.year == int(year)].dropna(subset=[x, y]) if year else df.groupby(["code", "name"], as_index=False)[[x, y]].mean().dropna()
    out = {"title": f"{x} 與 {y} 的相關" + (f"（{year} 學年度）" if year else "（歷年平均）"), "bullets": [], "tables": [], "chart": None, "notes": []}
    if len(d) < 5:
        out["bullets"].append("有效的學校不足 5 所，無法計算相關。")
        return out
    pr = stats.pearsonr(d[x], d[y])
    sr = stats.spearmanr(d[x], d[y])
    kt = stats.kendalltau(d[x], d[y])
    n = len(d)
    r = pr.statistic
    if n > 3 and abs(r) < 1:
        z = np.arctanh(r)
        se = 1 / math.sqrt(n - 3)
        lo, hi = np.tanh(z - 1.96 * se), np.tanh(z + 1.96 * se)
    else:
        lo = hi = float("nan")
    out["tables"].append({
        "title": "相關係數", "head": ["方法", "係數", "p 值", "95% 信賴區間"],
        "rows": [
            ["Pearson（線性）", _num(r, 3), _p(pr.pvalue), f"{_num(lo, 2)} ~ {_num(hi, 2)}"],
            ["Spearman（等級）", _num(sr.statistic, 3), _p(sr.pvalue), "—"],
            ["Kendall τ", _num(kt.statistic, 3), _p(kt.pvalue), "—"],
        ],
    })
    a = abs(r)
    strength = "幾乎沒有" if a < 0.1 else "很弱" if a < 0.3 else "中等" if a < 0.5 else "強" if a < 0.8 else "非常強"
    out["bullets"].append(f"n = {n} 所學校，Pearson r = {_num(r, 2)}，屬於{strength}的{'正' if r > 0 else '負'}相關，{_sig(pr.pvalue)}。")
    if abs(r - sr.statistic) > 0.3:
        out["bullets"].append("Pearson 與 Spearman 差距很大，通常是少數極端值拉動了結果，建議看散佈圖，必要時以 Spearman 為準。")
    lr = stats.linregress(d[x], d[y])
    out["bullets"].append(f"簡單迴歸：{x}每增加 1，{y}平均{'增加' if lr.slope > 0 else '減少'} {_num(abs(lr.slope), 4)}。")
    xs = [float(d[x].min()), float(d[x].max())]
    pts = [{"code": c, "name": _short(nm), "x": _f(xv), "y": _f(yv), "me": c == focus} for c, nm, xv, yv in zip(d.code, d.name, d[x], d[y])]
    out["chart"] = {"type": "scatter", "points": pts, "line": [[xs[0], _f(lr.intercept + lr.slope * xs[0])], [xs[1], _f(lr.intercept + lr.slope * xs[1])]], "xlabel": x, "ylabel": y}
    out["notes"].append("相關不等於因果；學校規模、公私立、地區都可能同時影響兩個指標。")
    return out


# ---------- 回歸 ----------
def reg(df, y, xs, focus, year, robust=True):
    import statsmodels.api as sm
    from statsmodels.stats.outliers_influence import variance_inflation_factor

    cols = [y] + list(xs)
    d = df[df.year == int(year)].dropna(subset=cols) if year else df.groupby(["code", "name"], as_index=False)[cols].mean().dropna()
    out = {"title": f"迴歸：{y} ~ " + " + ".join(xs) + (f"（{year} 學年度）" if year else "（歷年平均）"), "bullets": [], "tables": [], "chart": None, "notes": []}
    if len(d) < len(xs) + 6:
        out["bullets"].append(f"有效學校只有 {len(d)} 所，解釋變數 {len(xs)} 個，樣本太少，無法穩定估計。")
        return out
    X = sm.add_constant(d[list(xs)])
    m = sm.OLS(d[y], X).fit(cov_type="HC3" if robust else "nonrobust")
    ci = m.conf_int()
    sdy = d[y].std(ddof=1)
    rows = []
    for name in m.params.index:
        beta = "—" if name == "const" else _num(m.params[name] * d[name].std(ddof=1) / sdy, 3)
        rows.append(["截距" if name == "const" else name, _num(m.params[name], 4), _num(m.bse[name], 4), _num(m.tvalues[name], 2), _p(m.pvalues[name]), f"{_num(ci.loc[name, 0], 3)} ~ {_num(ci.loc[name, 1], 3)}", beta])
    out["tables"].append({"title": "OLS 迴歸係數" + ("（HC3 穩健標準誤）" if robust else ""), "head": ["變數", "係數", "標準誤", "t", "p 值", "95% 信賴區間", "標準化係數 β"], "rows": rows})
    out["tables"].append({"title": "模型整體", "head": ["學校數", "R²", "調整後 R²", "F 檢定 p"], "rows": [[int(m.nobs), _num(m.rsquared, 3), _num(m.rsquared_adj, 3), _p(m.f_pvalue)]]})
    out["bullets"].append(f"模型可解釋 {_num(m.rsquared * 100, 1)}% 的{y}差異（調整後 {_num(m.rsquared_adj * 100, 1)}%），整體{_sig(m.f_pvalue)}。")
    for name in xs:
        p = m.pvalues[name]
        out["bullets"].append(f"控制其他變數後，{name}每增加 1，{y}平均{'增加' if m.params[name] > 0 else '減少'} {_num(abs(m.params[name]), 4)}，{_sig(p)}。")
    if len(xs) > 1:
        vifs = [(name, variance_inflation_factor(X.values, i)) for i, name in enumerate(X.columns) if name != "const"]
        high = [f"{n}（{v:.1f}）" for n, v in vifs if v > 5]
        out["tables"].append({"title": "共線性檢查（VIF，超過 5 要小心）", "head": ["變數", "VIF"], "rows": [[n, _num(v, 2)] for n, v in vifs]})
        if high:
            out["bullets"].append("這些變數彼此高度相關，個別係數不穩定：" + "、".join(high) + "。")
    mine = d[d.code == focus]
    if len(mine):
        i = mine.index[0]
        pred = float(m.fittedvalues[i])
        act = float(d.loc[i, y])
        res = act - pred
        z = res / float(np.sqrt(m.scale)) if m.scale > 0 else float("nan")
        out["bullets"].append(f"以同類學校的模式預測，本校{y}應為 {_num(pred, 2)}，實際 {_num(act, 2)}，{'高於' if res > 0 else '低於'}預期 {_num(abs(res), 2)}（標準化殘差 {_num(z, 2)}）。")
    fitted = m.fittedvalues
    out["chart"] = {
        "type": "resid",
        "points": [{"code": c, "name": _short(nm), "x": _f(f), "y": _f(a), "me": c == focus} for c, nm, f, a in zip(d.code, d.name, fitted, d[y])],
        "xlabel": f"預測的{y}", "ylabel": f"實際的{y}",
    }
    out["notes"].append("OLS 迴歸描述的是關聯，不是因果；樣本是全部學校，p 值僅作大小判斷參考。" + ("標準誤採 HC3 穩健估計，較不怕變異數不均。" if robust else ""))
    return out


# ---------- 入口 ----------
def run(payload_json):
    p = json.loads(payload_json)
    kind = p["kind"]
    prm = p.get("params", {})
    rows = p["rows"]
    focus = p["focus"]
    ycol = prm["y"]
    xs = prm.get("xs", [])
    unit = prm.get("unit", "")
    cols = [ycol] + [c for c in xs if c != ycol]
    df = _frame(rows, cols)
    if df.empty:
        return json.dumps({"error": "沒有資料"}, ensure_ascii=False)
    if kind == "trend":
        out = trend(df, ycol, focus, unit)
    elif kind == "diff":
        out = diff(df, ycol, focus, unit, prm)
    elif kind == "corr":
        out = corr(df, xs[0], ycol, focus, prm.get("xunit", ""), unit, prm.get("year"))
    elif kind == "reg":
        out = reg(df, ycol, xs, focus, prm.get("year"), prm.get("robust", True))
    else:
        out = {"error": f"未知分析：{kind}"}
    return json.dumps(out, ensure_ascii=False, allow_nan=False)
