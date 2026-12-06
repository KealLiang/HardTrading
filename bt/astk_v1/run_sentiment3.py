# -*- coding: utf-8 -*-
"""
Level 0 · R5：2020 年后子样本
--------------------------------------------------------------------
Q1 显示情绪区分度在 2013-2019 有 +3.91pp、2020-2026 只剩 +0.74pp。
这里检查「把闸门套到 S1 上」在 2020 年后是否还成立，并做符号一致性检验：
逐年 A(信号) - R(随机) 的符号，比一个总平均更能说明稳定性。
"""
import os, sys, json
import numpy as np
import pandas as pd
sys.path.insert(0, r"D:/Trading/bt/astk_v1")
import run_sentiment as rs

OUT, RES = rs.OUT, rs.RES


def main():
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    dates = meta["calendar_dates"]
    df = pd.read_csv(os.path.join(OUT, "sent_daily.csv"), index_col=0)
    p = df["p_comp"].to_numpy()
    n_cal = len(dates)
    yr = np.array([int(d[:4]) for d in dates])
    ok = np.isfinite(p)
    post = yr >= 2020

    os.environ["STRATEGY"] = "S1"
    os.environ["COST"] = str(rs.COST)
    import run_backtest as rb
    m, cal, off, _, codes, G = rb.load()
    S1 = np.load(os.path.join(OUT, "sig_S1.npy"))

    def one(cal_ok, name):
        A, _ = rb.build(m, cal, off, S1, codes, G, "A", cal_ok=cal_ok)
        med = int(np.median(A["hold_bars"]))
        Rs = [rb.build(m, cal, off, S1, codes, G, "D", seed=200 + sd,
                       k_cap=25, hold=med, cal_ok=cal_ok)[0] for sd in range(rs.SEEDS)]
        Rall = pd.concat(Rs, ignore_index=True)
        ya = A.assign(y=yr[A["entry_calid"].to_numpy()])
        yr_ = Rall.assign(y=yr[Rall["entry_calid"].to_numpy()])
        ga = ya.groupby("y")["ret_net"].mean()
        gr = yr_.groupby("y")["ret_net"].mean()
        d = dict(name=name, n=int(len(A)),
                 A_mean=float(A["ret_net"].mean()),
                 R_mean=float(Rall["ret_net"].mean()),
                 edge=float(A["ret_net"].mean() - Rall["ret_net"].mean()),
                 hot_days=int(cal_ok.sum()) if cal_ok is not None else None,
                 by_year={int(y): dict(a=float(ga[y]), r=float(gr[y]),
                                       n_a=int((ya["y"] == y).sum()) if hasattr(ta := ya, "y") else 0)
                          for y in ga.index})
        print("  %-22s n=%7d A=%+6.2f%% R=%+6.2f%% edge=%+6.2fpp"
              % (name, len(A), d["A_mean"] * 100, d["R_mean"] * 100, d["edge"] * 100), flush=True)
        return d

    res = {}
    res["base"] = one(post & ok, "2020后·无闸门")

    g20 = np.zeros(n_cal, bool); g20[post & ok & (p >= 0.8)] = True
    res["hot20"] = one(g20, "2020后·只在最热20%")
    g40 = np.zeros(n_cal, bool); g40[post & ok & (p >= 0.6)] = True
    res["hot40"] = one(g40, "2020后·只在最热40%")

    by = res["hot20"]["by_year"]
    pos = [y for y in by if by[y]["a"] > by[y]["r"]]
    res["hot20"]["pos_years"] = pos
    res["hot20"]["n_years"] = len(by)
    # 去掉增益最大的一年后的 edge
    if by:
        big = max(by, key=lambda y: by[y]["a"] - by[y]["r"])
        ba = np.mean([by[y]["a"] for y in by if y != big])
        br = np.mean([by[y]["r"] for y in by if y != big])
        res["hot20"]["drop_big_year"] = dict(year=int(big), edge_if_dropped=float(ba - br))
    json.dump(res, open(os.path.join(RES, "sent_2020.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    print("\n=== 2020后·只在最热20% 逐年 A-R ===")
    for y in sorted(by):
        v = (by[y]["a"] - by[y]["r"]) * 100
        print("   %d  A-R=%+6.2fpp  A=%+6.2f%% R=%+6.2f%%   n_A=%d"
              % (y, v, by[y]["a"] * 100, by[y]["r"] * 100, by[y]["n_a"]))
    print("\n   正号年数 %d/%d；剔除增益最大年 %d 后 edge 变为 %+.2fpp"
          % (len(pos), len(by), res["hot20"]["drop_big_year"]["year"],
             res["hot20"]["drop_big_year"]["edge_if_dropped"] * 100))


if __name__ == "__main__":
    main()
