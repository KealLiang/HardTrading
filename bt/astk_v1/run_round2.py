# -*- coding: utf-8 -*-
"""
第二轮：流动性过滤 + S3 止损（附录 A 口径不变，只加两处过滤/规则）

1) 流动性过滤：信号当日「20 日均成交额」需 ≥ 当日全市场截面中位数（已知于收盘，无未来函数）
2) S3 止损：同一批入场信号，出场规则加「自入场价回撤 ≥ S3_SL 即离场」

对照组口径不变：R = 随机入场 + 与 A 相同的中位持有期（10 种子合并）。
产出 results/r2_<tag>.json + results/trades_<tag>_A.csv
用法：TAGS="S1L S2L S3L S4L" python run_round2.py
      TAGS="S3SL05 S3SL08 S3SL12" python run_round2.py
"""
import os, sys, json, time, importlib
import numpy as np
import pandas as pd

BASE = r"D:/Trading/bt/astk_v1"
OUT = os.path.join(BASE, "out")
RES = os.path.join(BASE, "results")
sys.path.insert(0, BASE)
import run_backtest as rb

COST = float(os.environ.get("COST", "0.001"))
TAGS = os.environ.get("TAGS", "S1L").split()


def build_liq(meta, cal, off):
    """liq_ok[i] = 该 bar 的 20 日均成交额 ≥ 当日截面中位数（含当日，故收盘可知）"""
    p = os.path.join(OUT, "liq_ok.npy")
    if os.path.exists(p):
        return np.load(p)
    px = np.load(os.path.join(OUT, "px.npy"), mmap_mode="r")
    amt = np.asarray(px[:, 5], dtype=np.float64)
    a20 = np.full(len(amt), np.nan)
    for i in range(len(off) - 1):
        i0, i1 = int(off[i]), int(off[i + 1])
        a20[i0:i1] = pd.Series(amt[i0:i1]).rolling(20).mean().to_numpy()
    df = pd.DataFrame({"cal": np.asarray(cal), "a": a20})
    med = df.groupby("cal")["a"].median()
    thr = med.reindex(np.asarray(cal)).to_numpy()
    liq = np.nan_to_num(a20) >= np.nan_to_num(thr) if True else None
    liq &= np.isfinite(a20) & np.isfinite(thr)
    np.save(p, liq)
    print(f"  liq_ok: {liq.mean()*100:.1f}% 的 bar 通过流动性门槛", flush=True)
    return liq


def load_all():
    os.environ["STRATEGY"] = "S1"
    os.environ["S3_SL"] = "0"
    meta, cal, off, _, codes, G = rb.load()
    sig = {k: np.load(os.path.join(OUT, f"sig_{k}.npy")) for k in ("S1", "S2", "S3", "S4")}
    return meta, cal, off, codes, G, sig


def filt(sig, off, liq):
    gi = off[sig[:, 0].astype(np.int64)] + sig[:, 1].astype(np.int64)
    return sig[liq[gi]]


def comp_med(A):
    if len(A) == 0:
        return float("nan")
    g = A.groupby("sym", sort=False)["ret_net"].apply(lambda x: (1 + x).prod())
    return float(np.median(g.to_numpy()))


def run_one(tag, strat, sig_arr, meta, cal, off, codes, G, sl=None, tgt=None, r_allowed=None):
    os.environ["STRATEGY"] = strat
    os.environ["S3_SL"] = str(sl if sl is not None else 0.0)
    os.environ["S3_TGT"] = str(tgt if tgt is not None else 99.0)
    os.environ["COST"] = str(COST)
    importlib.reload(rb)
    t0 = time.time()
    A, st = rb.build(meta, cal, off, sig_arr, codes, G, "A")
    med = int(np.median(A["hold_bars"])) if len(A) else 20
    parts = []
    for sd in range(10):
        Rp, _ = rb.build(meta, cal, off, sig_arr, codes, G, "D", seed=100 + sd, k_cap=25,
                          hold=med, allowed=r_allowed)
        parts.append(Rp)
    R = pd.concat(parts, ignore_index=True)
    a = rb.stats_block(A); r = rb.stats_block(R)
    t = rb.welch_t(A, R)
    res = dict(tag=tag, strategy=strat, sl=sl, tgt=tgt, cost=COST, signals=st, r_universe="liq" if r_allowed is not None else "all",
               period=dict(first=str(meta["calendar_dates"][int(A["entry_calid"].min())]),
                           last=str(meta["calendar_dates"][int(A["exit_calid"].max())])),
               A=a, R=r, A_vs_R=t, comp_med=comp_med(A), median_hold=med,
               runtime_s=round(time.time() - t0, 1))
    with open(os.path.join(RES, f"r2_{tag}.json"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    A[["sym", "strategy", "group", "discT", "entry_bar", "exit_bar", "entry_calid", "exit_calid",
       "entry_px", "exit_px", "ret_px", "ret_idx", "ret_net", "hold_bars"]].to_csv(
        os.path.join(RES, f"trades_{tag}_A.csv"), index=False, encoding="utf-8-sig")
    print(f"  {tag:7s} n={a['n']:7,} mean={a['mean']*100:+.3f}% med={a['median']*100:+.3f}% "
          f"win={a['win']*100:.1f}% payoff={a['payoff']:.2f} hold={med} "
          f"| R={r['mean']*100:+.3f}% A-R={t['diff']*100:+.3f}pp t={t['t']:.2f} "
          f"| comp={res['comp_med']:.3f}x  [{res['runtime_s']}s]", flush=True)
    return res


def main():
    t0 = time.time()
    meta, cal, off, codes, G, sig = load_all()
    liq = build_liq(meta, cal, off)
    out = {}
    for tag in TAGS:
        if tag.endswith("L") and tag[:2] in ("S1", "S2", "S3", "S4"):
            strat = tag[:2]
            s = filt(sig[strat], off, liq)
            print(f"[{tag}] 信号 {len(sig[strat]):,} -> 流动性过滤后 {len(s):,}", flush=True)
            out[tag] = run_one(tag, strat, s, meta, cal, off, codes, G,
                               tgt=(1.05 if strat == "S3" else None), r_allowed=liq)
        elif tag.startswith("S3SL") and tag[:2] == "S3":
            sl = int(tag[4:]) / 100.0
            s = filt(sig["S3"], off, liq)
            print(f"[{tag}] 信号 {len(s):,}  止损 {sl*100:.0f}%", flush=True)
            out[tag] = run_one(tag, "S3", s, meta, cal, off, codes, G, sl=sl, r_allowed=liq)
        elif tag.startswith("S3TP") and tag[:2] == "S3":
            tgt = None if tag.endswith("NO") else 1.0 + int(tag[4:]) / 100.0
            s = filt(sig["S3"], off, liq)
            print(f"[{tag}] 信号 {len(s):,}  止盈 {'关闭' if tgt is None else f'{(tgt-1)*100:.0f}%'}", flush=True)
            out[tag] = run_one(tag, "S3", s, meta, cal, off, codes, G, tgt=tgt, r_allowed=liq)
        else:
            print("未知 tag:", tag)
    print("done %.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
