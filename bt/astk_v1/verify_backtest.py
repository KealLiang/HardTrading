# -*- coding: utf-8 -*-
"""
独立复核脚本（§7）
不复用回测的算价函数与特征函数：直接从原始 CSV 重读、重算入场价/出场价/收益/信号条件。
逐项断言必须全部为 0。
用法：STRATEGY=S1 python verify_backtest.py
"""
import os, json, time
import numpy as np
import pandas as pd

RAW = r"D:/Trading/data/astocks"
OUT = r"D:/Trading/bt/astk_v1/out"
RES = r"D:/Trading/bt/astk_v1/results"
STRATEGY = os.environ.get("STRATEGY", "S1")
COST = 0.001
BAD_PCT = 0.31
WARMUP = 60
MAX_DELAY = 5
TOL = 2e-5


def read_raw(sym):
    fn = os.path.join(RAW, sym + ".csv")
    df = pd.read_csv(fn, header=None, dtype={0: str})
    if len(df) < 10:
        return None
    dcol = df.iloc[:, 0]
    okdate = dcol.notna().to_numpy()
    d = dcol.astype(str)
    o = pd.to_numeric(df.iloc[:, 2], errors="coerce").to_numpy(float)
    c = pd.to_numeric(df.iloc[:, 3], errors="coerce").to_numpy(float)
    h = pd.to_numeric(df.iloc[:, 4], errors="coerce").to_numpy(float)
    l = pd.to_numeric(df.iloc[:, 5], errors="coerce").to_numpy(float)
    v = pd.to_numeric(df.iloc[:, 6], errors="coerce").to_numpy(float)
    pct = pd.to_numeric(df.iloc[:, 9], errors="coerce").to_numpy(float)
    keep = np.isfinite(o) & np.isfinite(c) & np.isfinite(h) & np.isfinite(l) & okdate
    d = d.to_numpy()[keep]
    o, c, h, l, v = o[keep], c[keep], h[keep], l[keep], v[keep]
    pct = np.nan_to_num(pct[keep], nan=0.0) / 100.0
    if len(c) < 10:
        return None
    r = np.empty_like(c); r[0] = np.nan; r[1:] = c[1:] / c[:-1] - 1.0
    bad = (c <= 0) | (np.abs(np.nan_to_num(r)) > BAD_PCT) | ~np.isfinite(r)
    bad[0] = False
    cut = int(np.where(bad)[0].max()) + 1 if bad.any() else 0
    pct_r = np.nan_to_num(r, nan=0.0)   # 引擎与复核统一口径：涨跌幅取收盘比价
    return dict(d=d[cut:], o=o[cut:], c=c[cut:], h=h[cut:], l=l[cut:], v=v[cut:],
                pct=pct_r[cut:], pct_col=pct[cut:], cut=cut)


def rmean(x, k):
    out = np.full(len(x), np.nan)
    cs = np.cumsum(np.r_[0.0, x])
    out[k - 1:] = (cs[k:] - cs[:-k]) / k
    return out


def prep_signals(s):
    o, c, v = s["o"], s["c"], s["v"]
    n = len(c)
    if STRATEGY == "S1":
        ma5, ma20 = rmean(c, 5), rmean(c, 20)
        up = ma5 > ma20
        out = up & np.r_[False, ~up[:-1]]
        eps = 1e-9 * np.maximum(1.0, c)
        tie = (np.abs(ma5 - ma20) <= eps) | (np.abs(np.r_[np.nan, (ma5 - ma20)[:-1]]) <= eps)
        tie = np.nan_to_num(tie).astype(bool)
    elif STRATEGY == "S2":
        mx = pd.Series(c).rolling(20).max().to_numpy()
        vm = np.r_[np.nan, rmean(v, 20)[:-1]]
        out = (c >= mx) & (v > 1.5 * vm)
    elif STRATEGY == "S4":
        vm = np.r_[np.nan, rmean(v, 20)[:-1]]
        gap = o / np.r_[np.nan, c[:-1]] - 1.0
        out = (gap >= 0.05) & (v > 1.5 * vm) & (c > o)
    else:
        out = c > o
    out = np.nan_to_num(out).astype(bool)
    out[:WARMUP] = False
    if STRATEGY != "S1":
        tie = np.zeros(n, bool)
    tie[:WARMUP] = False
    return out, tie


def main():
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    dates = meta["calendar_dates"]
    summ = json.load(open(os.path.join(RES, f"summary_{STRATEGY}_{COST:.4f}.json"), encoding="utf-8"))
    keys = ("entry_px", "exit_px", "ret", "fee_identity", "t_plus_1", "entry_ge_discT1",
            "entry_over_delay", "limit_block", "signal_repro", "overlap", "acct_identity")
    fail = {k: 0 for k in keys}
    seen = dict(trades=0, delay_hist={})
    syms_seen = set()

    for grp in ("A", "B"):
        f = os.path.join(RES, f"trades_{STRATEGY}_{grp}_{COST:.4f}.csv")
        if not os.path.exists(f):
            continue
        df = pd.read_csv(f)
        if len(df) == 0:
            continue
        seen["trades"] += len(df)
        for sym, g in df.groupby("sym", sort=False):
            s = read_raw(sym)
            if s is None:
                fail["entry_px"] += len(g); continue
            syms_seen.add(sym)
            n = len(s["c"])
            ei = g["entry_bar"].to_numpy()
            xi = g["exit_bar"].to_numpy()
            dti = g["discT"].to_numpy()
            if ei.max() >= n or xi.max() >= n:
                fail["entry_px"] += len(g); continue

            fail["entry_px"] += int((np.abs(g["entry_px"].to_numpy() / s["o"][ei] - 1) > TOL).sum())
            fail["exit_px"] += int((np.abs(g["exit_px"].to_numpy() / s["o"][xi] - 1) > TOL).sum())
            rt = s["o"][xi] / s["o"][ei] - 1.0
            fail["ret"] += int((np.abs(g["ret_px"].to_numpy() - rt) > 5e-6).sum())
            fail["fee_identity"] += int((np.abs(g["ret_net"].to_numpy() - ((1 + rt) * (1 - COST) - 1)) > 1e-6).sum())
            fail["t_plus_1"] += int((xi <= ei).sum())
            delta = ei - dti
            fail["entry_ge_discT1"] += int((delta < 1).sum())
            fail["entry_over_delay"] += int((delta > 1 + MAX_DELAY).sum())
            for k, v_ in pd.Series(delta - 1).value_counts().items():
                seen["delay_hist"][str(int(k))] = seen["delay_hist"].get(str(int(k)), 0) + int(v_)

            code = sym.split("_")[0]
            if code[:3] in ("300", "301"):
                lim = np.array([0.20 if dates[int(x)] >= "2020-08-24" else 0.10 for x in g["entry_calid"]])
            elif code[:3] in ("688", "689"):
                lim = np.full(len(ei), 0.20)
            elif code[0] in ("4", "8") or code[:3] == "920":
                lim = np.full(len(ei), 0.30)
            else:
                lim = np.full(len(ei), 0.10)
            band = np.abs(s["pct"][ei] - (lim - 0.003)) <= 5e-4
            fail["limit_block"] += int(((s["pct"][ei] >= lim - 0.003) & ~band).sum())
            seen["boundary_band"] = seen.get("boundary_band", 0) + int(band.sum())

            sig, tie = prep_signals(s)
            fail["signal_repro"] += int((~(sig | tie)[dti]).sum())
            seen["tie_band"] = seen.get("tie_band", 0) + int((tie & ~sig)[dti].sum())

            o_ = np.argsort(ei)
            fail["overlap"] += int((ei[o_][1:] <= xi[o_][:-1]).sum())

    tot = summ["signals"]["taken"] + summ["signals"]["blocked"] + summ["signals"]["void"] + summ["signals"]["reject"]
    if summ["signals"]["signals"] != tot:
        fail["acct_identity"] = 1

    res = dict(strategy=STRATEGY, cost=COST, script=os.path.abspath(__file__),
               run_at=time.strftime("%Y-%m-%d %H:%M:%S"), fail=fail,
               seen=dict(trades=seen["trades"], symbols=len(syms_seen), delay_hist=seen["delay_hist"]),
               acct=dict(signals=summ["signals"]["signals"], taken=summ["signals"]["taken"],
                         blocked=summ["signals"]["blocked"], void=summ["signals"]["void"],
                         reject=summ["signals"]["reject"], total=tot),
               lag_rule="readyK == discT (lag=0); delta-1 = 涨停顺延根数, 上限 5")
    res["pass"] = all(v == 0 for v in fail.values())
    with open(os.path.join(RES, f"verify_{STRATEGY}.json"), "w", encoding="utf-8") as fh:
        json.dump(res, fh, ensure_ascii=False, indent=1)
    print("[%s] trades=%s syms=%d delay=%s" % (STRATEGY, format(seen["trades"], ","), len(syms_seen), seen["delay_hist"]))
    print("  nonzero:", {k: v for k, v in fail.items() if v})
    print("  acct:", res["acct"], "->", "PASS" if res["pass"] else "FAIL")
    return res["pass"]


if __name__ == "__main__":
    main()
