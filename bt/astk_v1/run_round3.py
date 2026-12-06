# -*- coding: utf-8 -*-
"""
第三轮：修正随机基准的抽样偏差，并用「总体基准」交叉验证

背景：原随机组按「每标的固定 25 次」抽样，等于标的等权；A 组的信号数随历史长度增长，
接近 bar 加权。两种权重不可比，会让 A−R 系统性偏高。本轮改为：
  R_grp = 随机入场，按「有效 bar 数」等比例 + 时间分层抽样（与 A 同权），沿用全部执行约束
  R_pop = 池子基准，直接对全部 (标的, bar) 求同持有期的等权前向收益（不含执行约束、无抽样）

A 组从 results/trades_<S>_A_成本.csv 读取（不重跑，保证与已交付结论同源）。
产出 results/r3_<tag>.json
用法：TAGS="S1 S2 S3 S4 S1L S2L S3L S4L" python run_round3.py
"""
import os, sys, json, time
import numpy as np
import pandas as pd

BASE = r"D:/Trading/bt/astk_v1"
OUT = os.path.join(BASE, "out")
RES = os.path.join(BASE, "results")
sys.path.insert(0, BASE)
os.environ.setdefault("STRATEGY", "S1")
os.environ.setdefault("COST", "0.001")
import run_backtest as rb

COST = float(os.environ.get("COST", "0.001"))
TAGS = os.environ.get("TAGS", "S1 S2 S3 S4").split()


def pop_bench(px, off, liq, H, col):
    """池子基准：全部合格 bar 的 H 根毛前向收益均值（bar 加权，无抽样、无执行约束）"""
    x = px[:, col].astype(np.float64); N = len(x)
    tot = 0.0; cnt = 0
    s_all = 0.0; n_all = 0
    W = 60          # 与引擎一致：前 60 根是不可交易/异常段，基准也不得计入
    for i in range(len(off) - 1):
        i0, i1 = int(off[i]), int(off[i + 1]); n = i1 - i0
        if n <= H + W + 1:
            continue
        seg = x[i0:i1]
        r = seg[H:] / seg[:n - H] - 1.0
        m = np.zeros(n - H, bool); m[W:] = True          # b ∈ [W, n-H-1]
        m &= np.isfinite(r)
        n_all += int(m.sum()); s_all += float(r[m].sum())
        if liq is not None:
            ml = m & liq[i0:i0 + n - H]
            tot += float(r[ml].sum()); cnt += int(ml.sum())
    out = dict(all_gross=s_all / max(1, n_all), all_n=int(n_all))
    if liq is not None and cnt:
        out.update(liq_gross=tot / cnt, liq_n=int(cnt))
    return out


def comp_med(A):
    g = A.groupby("sym", sort=False)["ret_net"].apply(lambda x: (1 + x).prod())
    return float(np.median(g.to_numpy())) if len(g) else float("nan")


def main():
    t0 = time.time()
    meta, cal, off, _, codes, G = rb.load()
    px = np.load(os.path.join(OUT, "px.npy"), mmap_mode="r")
    liq = np.load(os.path.join(OUT, "liq_ok.npy"))
    out = {}
    for tag in TAGS:
        strat = tag[:2] if tag[:2] in ("S1", "S2", "S3", "S4") else tag[:2].upper()
        isL = tag.endswith("L")
        f = os.path.join(RES, f"trades_{tag}_A.csv") if isL else \
            os.path.join(RES, f"trades_{tag}_A_{COST:.4f}.csv")
        if not os.path.exists(f):
            print("缺失:", f); continue
        A = pd.read_csv(f)
        med = int(np.median(A["hold_bars"]))
        parts = []
        for sd in range(10):
            Rp, _ = rb.build(meta, cal, off, np.load(os.path.join(OUT, f"sig_{strat}.npy")),
                             codes, G, "D", seed=100 + sd, k_cap=25, hold=med,
                             allowed=(liq if isL else None))
            parts.append(Rp)
        R = pd.concat(parts, ignore_index=True)
        t = rb.welch_t(A, R)
        pb = pop_bench(px, off, liq if isL else None, med, 0)
        key = "liq_gross" if isL else "all_gross"
        res = dict(tag=tag, strategy=strat, universe="liq" if isL else "all", cost=COST,
                   median_hold=med, A_mean=float(A["ret_net"].mean()),
                   A_median=float(A["ret_net"].median()), A_win=float((A["ret_net"] > 0).mean()),
                   A_n=int(len(A)), comp_med=comp_med(A),
                   R_grp=dict(mean=float(R["ret_net"].mean()), n=int(len(R)),
                              diff=t["diff"], t=t["t"]),
                   R_pop=dict(gross=float(pb[key]), net=float((1 + pb[key]) * (1 - COST) - 1),
                              n=int(pb.get("liq_n" if isL else "all_n", 0))),
                   runtime_s=round(time.time() - t0, 1))
        res["A_vs_pop"] = res["A_mean"] - res["R_pop"]["net"]
        with open(os.path.join(RES, f"r3_{tag}.json"), "w", encoding="utf-8") as fh:
            json.dump(res, fh, ensure_ascii=False, indent=1)
        print(f"  {tag:5s} A={res['A_mean']*100:+.3f}% (n={res['A_n']:,}, hold {med}) "
              f"R_grp={res['R_grp']['mean']*100:+.3f}% A-Rgrp={t['diff']*100:+.3f}pp t={t['t']:.2f} "
              f"| R_pop={res['R_pop']['net']*100:+.3f}% A-Rpop={res['A_vs_pop']*100:+.3f}pp "
              f"| comp={res['comp_med']:.3f}x", flush=True)
        out[tag] = res
    print("done %.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
