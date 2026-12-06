# -*- coding: utf-8 -*-
"""
Level 0 · 稳健性三检验
--------------------------------------------------------------------
Q1 的基础结果显示「情绪越热 -> 未来 N 日收益越高」（Q5 - Q1 在 10 日档 +2.37pp）。
这个发现必须先过三关，否则不能采信：

  R1 流动性池对照：把市场收益换成「只算流动性合格的一半股票」。
     若溢价消失 -> 所谓情绪效应只是小盘股 beta。
  R2 子区间对照：2013-2019 vs 2020-2026 分开算。
     若只有一段有效 -> 是某轮行情的产物，不是规律。
  R3 年度集中度：最热 20% 的交易日落在哪些年份。
     若集中在两轮牛市 -> 样本有效独立观测远少于表面笔数。

另外把闸门方向翻过来测一次（只在最热时交易），并明确标注：
这是由数据反推的假设，不是预设，不能当验证结果用。
"""
import os, json
import numpy as np
import pandas as pd
import run_sentiment as rs

BASE, OUT, RES = rs.BASE, rs.OUT, rs.RES


def main():
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    dates = meta["calendar_dates"]
    px = np.load(os.path.join(OUT, "px.npy"), mmap_mode="r")
    cal = np.load(os.path.join(OUT, "cal.npy"))

    df = rs.build_daily(meta, px, cal, dates)
    df = rs.add_sentiment(df)

    yr = pd.Series(df.index, index=df.index).str[:4].astype(int).to_numpy()

    # ---------- R1 流动性池
    r1 = {}
    for v in ("p_comp", "p_lu_share", "p_amt_log"):
        for N in (5, 10, 20):
            a = rs.quintile_table(df, v, N, "rm_open")
            b = rs.quintile_table(df, v, N, "rm_open_liq")
            gap_a = a["bins"][4]["mean"] - a["bins"][0]["mean"]
            gap_b = b["bins"][4]["mean"] - b["bins"][0]["mean"]
            r1["%s_H%d" % (v, N)] = dict(
                all=dict(q1=a["bins"][0]["mean"], q5=a["bins"][4]["mean"], gap=gap_a,
                         n=a["n"], all_mean=a["all_mean"]),
                liq=dict(q1=b["bins"][0]["mean"], q5=b["bins"][4]["mean"], gap=gap_b,
                         n=b["n"], all_mean=b["all_mean"]),
                keep=float(gap_b / gap_a) if abs(gap_a) > 1e-9 else float("nan"))
    json.dump(r1, open(os.path.join(RES, "sent_liq.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    # ---------- R2 子区间
    acts = df["n_stock"].to_numpy() > 0
    first = int(np.where(acts)[0][0])
    mid_year = 2020
    m_early = acts & (yr < mid_year)
    m_late = acts & (yr >= mid_year)
    r2 = {}
    for v in ("p_comp", "p_lu_share", "p_pos60"):
        for N in (5, 10, 20):
            a = rs.quintile_table(df, v, N, "rm_open", m_early)
            b = rs.quintile_table(df, v, N, "rm_open", m_late)
            r2["%s_H%d" % (v, N)] = dict(
                early=dict(q1=a["bins"][0]["mean"], q5=a["bins"][4]["mean"],
                           gap=a["bins"][4]["mean"] - a["bins"][0]["mean"], n=a["n"]),
                late=dict(q1=b["bins"][0]["mean"], q5=b["bins"][4]["mean"],
                          gap=b["bins"][4]["mean"] - b["bins"][0]["mean"], n=b["n"]))
    json.dump(r2, open(os.path.join(RES, "sent_subperiod.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    # ---------- R3 年度集中度
    p = df["p_comp"].to_numpy()
    hot = np.isfinite(p) & (p >= 0.8)
    cold = np.isfinite(p) & (p < 0.2)
    r3 = dict(hot_days=int(hot.sum()), cold_days=int(cold.sum()),
              valid_days=int(np.isfinite(p).sum()), first_date=dates[first],
              last_date=dates[-1],
              hot_by_year={int(y): int(n) for y, n in
                           zip(*np.unique(yr[hot], return_counts=True))},
              cold_by_year={int(y): int(n) for y, n in
                            zip(*np.unique(yr[cold], return_counts=True))})
    json.dump(r3, open(os.path.join(RES, "sent_year.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    # ---------- 闸门方向翻转（事后假设，明确标注）
    n_cal = len(dates)
    ok = np.isfinite(p)
    gates = {}
    g_hot = np.zeros(n_cal, bool); g_hot[ok & (p >= 0.8)] = True
    g_hot2 = np.zeros(n_cal, bool); g_hot2[ok & (p >= 0.6)] = True
    g_band = np.zeros(n_cal, bool); g_band[ok & (p >= 0.2) & (p < 0.8)] = True
    gates["H1_只在最热20%"] = g_hot
    gates["H2_只在最热40%"] = g_hot2
    gates["H3_只在中段20-80%"] = g_band
    gp = rs.run_gates(df, gates)
    gp["_meta"] = dict(cost=rs.COST, seeds=rs.SEEDS, win=rs.WIN,
                       note="闸门方向由 Q1 结果反推，属事后假设，非预设，不可当验证结论")
    json.dump(gp, open(os.path.join(RES, "sent_gate_dir.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    # ---------- R4 闸门效果的分年度拆解（判断是否靠单年）
    import run_backtest as rb
    S1 = np.load(os.path.join(OUT, "sig_S1.npy"))
    m, cal2, off2, _, codes, G = rb.load()
    yr_of_cal = np.array([int(x[:4]) for x in dates])

    def yearly(cal_ok):
        A, _ = rb.build(m, cal2, off2, S1, codes, G, "A", cal_ok=cal_ok)
        t = pd.DataFrame({"y": yr_of_cal[A["entry_calid"].to_numpy()],
                          "r": A["ret_net"].to_numpy()})
        agg = t.groupby("y")["r"].agg(["mean", "count"])
        return agg, float(A["ret_net"].mean()), int(len(A))

    agg0, mean0, n0 = yearly(None)
    agg1, mean1, n1 = yearly(g_hot)
    r4 = dict(base=dict(mean=mean0, n=n0,
                        by_year={int(k): dict(mean=float(v["mean"]), n=int(v["count"]))
                                 for k, v in agg0.iterrows()}),
              hot=dict(mean=mean1, n=n1,
                       by_year={int(k): dict(mean=float(v["mean"]), n=int(v["count"]))
                                for k, v in agg1.iterrows()}))
    r4["delta"] = {int(k): float(agg1.loc[k, "mean"] - agg0.loc[k, "mean"])
                   for k in agg0.index if k in agg1.index}
    json.dump(r4, open(os.path.join(RES, "sent_year_gate.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    print("\n=== R4 闸门效果分年度（H1 - 无闸门）===")
    for y in sorted(r4["delta"]):
        dv = r4["delta"][y] * 100
        print(f"  {y}  {dv:+7.2f}pp   (H1 n={r4['hot']['by_year'][y]['n']:>6,} "
              f"均值 {r4['hot']['by_year'][y]['mean']*100:+7.2f}%)")

    # ---------- 控制台摘要
    print("\n=== R1 流动性池对照（Q5-Q1，持有 10 日）===")
    for v in ("p_comp", "p_lu_share", "p_amt_log"):
        d = r1["%s_H10" % v]
        print(f"  {v:<12} 全池 {d['all']['gap']*100:+.2f}pp  合格池 {d['liq']['gap']*100:+.2f}pp  "
              f"保留 {d['keep']*100:.0f}%")

    print("\n=== R2 子区间对照（Q5-Q1，持有 10 日）===")
    for v in ("p_comp", "p_lu_share", "p_pos60"):
        d = r2["%s_H10" % v]
        print(f"  {v:<12} 2013-2019 {d['early']['gap']*100:+.2f}pp (n={d['early']['n']})   "
              f"2020-2026 {d['late']['gap']*100:+.2f}pp (n={d['late']['n']})")

    print("\n=== R3 年度集中度 ===")
    print("  最热 20%% 共 %d 天，分布:" % r3["hot_days"])
    for y, n in sorted(r3["hot_by_year"].items()):
        print(f"    {y}: {'#'*max(0, n//4)} {n}")
    print("  最冷 20%% 共 %d 天" % r3["cold_days"])


if __name__ == "__main__":
    main()
