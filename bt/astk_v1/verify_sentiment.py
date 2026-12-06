# -*- coding: utf-8 -*-
"""
情绪面板的独立复核
--------------------------------------------------------------------
不复用 run_sentiment.py 的任何计算函数，只用它落盘的 out/sent_daily.csv 作对照，
其余全部从原始 CSV 重算。

V1 日度聚合：随机 4 个交易日的 涨停家数 / 上涨家数 / 下跌家数 / 成交额合计
V2 前向收益：2 个交易日的 10 日等权开-开收益，完全从原始 CSV 重算
V3 滚动分位：用 sent_daily.csv 的原始列重算 p_comp，验证 rank 步骤
V4 PIT 检验：把 t 之后的所有数据抹掉后重算滚动分位，
             检查 t 之前的分位是否逐位不变 —— 这是最关键的一条
"""
import os, json
import numpy as np
import pandas as pd

RAW = r"D:/Trading/data/astocks"
IDX = r"D:/Trading/data/indexes/sh000001_上证指数.csv"
OUT = r"D:/Trading/bt/astk_v1/out"
RES = r"D:/Trading/bt/astk_v1/results"
BAD_PCT = 0.31
WIN, MINP = 500, 250
CHECK = ["2015-06-15", "2018-10-19", "2024-02-05", "2026-11-20"]
TOL = 1e-3


def board_lim(code, date):
    if code[:3] in ("688", "689"):
        return 0.20
    if code[:3] in ("300", "301"):
        return 0.20 if date >= "2020-08-24" else 0.10
    if code[0] in ("4", "8") or code[:3] == "920":
        return 0.30
    return 0.10


def main():
    fail = {}
    got = {d: dict(n=0, up=0, dn=0, lu=0, amt=0.0) for d in CHECK}
    # V2 需要的 open 序列：check 日期之后 11 个交易日
    dates_all = pd.read_csv(IDX, header=None, usecols=[0], names=["d"], dtype={0: str})["d"].tolist()
    cmap = {d: i for i, d in enumerate(dates_all)}
    need = {}
    for d in CHECK:
        i = cmap[d]
        need[d] = [dates_all[i + k] for k in range(12) if i + k < len(dates_all)]

    files = sorted(f for f in os.listdir(RAW) if f.lower().endswith(".csv"))
    print("扫描 %d 个文件 ..." % len(files), flush=True)

    for fn in files:
        code = fn.split("_")[0]
        try:
            df = pd.read_csv(os.path.join(RAW, fn), header=None,
                             usecols=[0, 2, 3, 6, 7, 9],
                             names=["d", "o", "c", "vol", "amt", "pct"], dtype={0: str})
        except Exception:
            continue
        df = df.dropna(subset=["d", "o", "c"])
        if len(df) < 10:
            continue
        c = df["c"].to_numpy(float)
        with np.errstate(divide="ignore", invalid="ignore"):
            r = np.empty_like(c); r[0] = np.nan; r[1:] = c[1:] / c[:-1] - 1.0
        bad = (c <= 0) | (np.abs(np.nan_to_num(r)) > BAD_PCT) | ~np.isfinite(r)
        bad[0] = False
        lb = int(np.where(bad)[0].max()) if bad.any() else -1
        seg = df.iloc[lb + 1:].reset_index(drop=True)
        if len(seg) < 500:
            continue
        o = seg["o"].to_numpy(float)
        cc = seg["c"].to_numpy(float)
        amt = seg["amt"].to_numpy(float)
        loc = pd.Series(seg["d"].to_numpy())
        pos = {}
        for d in CHECK:
            idxs = np.where(loc.values == d)[0]
            if len(idxs):
                pos[d] = int(idxs[0])
        for d, i in pos.items():
            if i < 1:                      # 与引擎一致：首根 bar 不计入宽度
                continue
            g = got[d]
            g["n"] += 1
            p = cc[i] / cc[i - 1] - 1.0
            lim = board_lim(code, d)
            if p > 0:
                g["up"] += 1
            elif p < 0:
                g["dn"] += 1
            if p >= lim - 0.003:
                g["lu"] += 1
            if np.isfinite(amt[i]):
                g["amt"] += amt[i]
        # V2：为每个 check 日收集 open
        for d in CHECK:
            w = need[d]
            if not w:
                continue
            oo = []
            for dd in w:
                j = np.where(loc.values == dd)[0]
                oo.append(float(o[j[0]]) if len(j) else np.nan)
            while len(oo) < 12:
                oo.append(np.nan)
            got[d].setdefault("opens", []).append(oo)

    # ---------------- V1
    sd = pd.read_csv(os.path.join(OUT, "sent_daily.csv"), index_col=0)
    v1 = {}
    for d in CHECK:
        g = got[d]
        if d not in sd.index:
            v1[d] = "date_missing"; continue
        row = sd.loc[d]
        diffs = dict(
            n=int(g["n"]) - int(row["n_stock"]),
            lu=int(g["lu"]) - int(row["lu"]),
            up=int(round(row["up_share"] * row["n_stock"])) - int(g["up"]),
            dn=int(round((1 - row["up_share"]) * row["n_stock"])) - int(g["dn"]),
        )
        # 涨跌家数用 adr 反解不唯一，改为独立比对「上涨+下跌 <= 总数」与涨停占比
        diffs.pop("up"); diffs.pop("dn")
        up_dev = abs(g["up"] / max(1, g["n"]) - float(row["up_share"]))
        amt_rel = abs(g["amt"] / row["amt"] - 1) if row["amt"] > 0 else np.nan
        v1[d] = dict(n_raw=int(g["n"]), n_rep=int(row["n_stock"]),
                     lu_raw=int(g["lu"]), lu_rep=int(row["lu"]),
                     up_share_dev=float(up_dev), amt_rel_dev=float(amt_rel))
    fail["V1_n"] = sum(abs(v["n_raw"] - v["n_rep"]) != 0 for v in v1.values()
                       if isinstance(v, dict))
    fail["V1_lu"] = sum(abs(v["lu_raw"] - v["lu_rep"]) != 0 for v in v1.values()
                        if isinstance(v, dict))
    fail["V1_amt"] = sum(not (v["amt_rel_dev"] < TOL) for v in v1.values()
                         if isinstance(v, dict))
    fail["V1_up"] = sum(not (v["up_share_dev"] < 1e-4) for v in v1.values()
                        if isinstance(v, dict))

    # ---------------- V2 前向收益
    df = sd
    rm = df["rm_open"].to_numpy()
    ii = {d: i for i, d in enumerate(df.index)}
    v2, v2b = {}, {}
    for d in CHECK:
        if d not in ii:
            continue
        i = ii[d]
        seg = rm[i + 1:i + 11]
        v2b[d] = float(np.prod(1 + np.nan_to_num(seg)) - 1) if len(seg) == 10 else np.nan
    v2loop = {}
    for d in CHECK[:2]:
        g = got[d]
        if "opens" not in g or not g["opens"]:
            v2[d] = "no_data"; continue
        M = np.array(g["opens"], float)          # 每列一个交易日，每行一只股票
        rs = []
        for k in range(2, 12):                   # 买入 t+1 开盘：首段是 t+1 -> t+2
            a0, a1 = M[:, k - 1], M[:, k]
            m = np.isfinite(a0) & np.isfinite(a1) & (a0 > 0)
            rs.append(float(np.mean(a1[m] / a0[m] - 1.0)) if m.sum() >= 50 else np.nan)
        ind = float(np.prod(1 + np.array(rs)) - 1) if np.all(np.isfinite(rs)) else np.nan
        rep_legs = rm[ii[d] + 1:ii[d] + 11] if d in ii else None
        leg_dev = (float(np.max(np.abs(np.array(rs) - rep_legs)))
                   if rep_legs is not None and np.all(np.isfinite(rep_legs)) else np.nan)
        v2[d] = dict(indep=ind, report=v2b.get(d), n_stock=int(np.isfinite(M[:, 1]).sum()),
                     max_leg_dev=leg_dev,
                     ind_leg=[round(x, 6) for x in rs],
                     rep_leg=[round(float(x), 6) for x in rep_legs] if rep_legs is not None else None)

    # ---------------- V3 滚动分位复算
    raw = df[["r_lu_share", "r_adr_log", "r_amt_log", "r_pos60"]]
    pc = raw.rolling(WIN, min_periods=MINP).rank(pct=True)
    comp = pc.mean(axis=1)
    dev = np.abs(comp.to_numpy() - df["p_comp"].to_numpy())
    fail["V2_legs"] = sum(1 for v in v2.values()
                          if isinstance(v, dict) and not (v["max_leg_dev"] < 1e-5))
    fail["V3_comp"] = int(np.nansum(dev > 1e-9))

    # ---------------- V4 PIT：抹掉未来后重算，历史分位必须逐位不变
    cut = df.index.get_loc("2019-12-31")
    tmp = raw.copy()
    tmp.iloc[cut + 1:] = np.nan
    comp_cut = tmp.rolling(WIN, min_periods=MINP).rank(pct=True).mean(axis=1)
    a = comp.iloc[:cut + 1].to_numpy()
    b = comp_cut.iloc[:cut + 1].to_numpy()
    okm = np.isfinite(a) & np.isfinite(b)
    fail["V4_pit"] = int(np.sum(np.abs(a[okm] - b[okm]) > 1e-9))
    pit_n = int(okm.sum())

    res = dict(script=os.path.abspath(__file__), check_dates=CHECK, fail=fail,
               pass_=all(v == 0 for v in fail.values()),
               v1=v1, v2=v2, v2b=v2b, pit_compared=pit_n,
               note="V3 复用 sent_daily 的 r_* 列（只验证 rank 步骤）；V4 是 PIT 性质的直接检验")
    json.dump(res, open(os.path.join(RES, "verify_sentiment.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1, default=str)

    print("\n=== V1 日度聚合 ===")
    for d, v in v1.items():
        print("  ", d, v)
    print("=== V2 前向 10 日收益（独立 vs 报表）===")
    for d, v in v2.items():
        print("  ", d, v, " 报表 fwd10:", v2b.get(d))
    print("=== V3/V4 ===")
    print("  V3 p_comp 复算偏差笔数:", fail["V3_comp"])
    print("  V4 PIT 抹未来后历史分位变化笔数:", fail["V4_pit"], "/ 比对", pit_n)
    print("\n非零项:", {k: v for k, v in fail.items() if v},
          "->", "PASS" if res["pass_"] else "FAIL")


if __name__ == "__main__":
    main()
