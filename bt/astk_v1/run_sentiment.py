# -*- coding: utf-8 -*-
"""
Level 0 · 市场情绪状态的回测
--------------------------------------------------------------------
三个问题，按顺序回答：
  Q1 情绪状态对未来 N 日市场收益有没有区分度？（不套策略，最干净）
  Q2 套到 S1 上，加「情绪闸门」能不能改善？
  Q3 如果能，改善是「择时的 beta」还是「策略的 alpha」？
      对照：同一闸门下，随机入场的改善幅度必须一起看。

口径铁律
--------
1. 情绪变量只用当日收盘及之前的数据；分位数用【滚动窗口】，绝不用全样本分位
2. 状态在 t 日收盘确定 → 最早 t+1 开盘成交，持有至 t+1+N 开盘
3. 市场收益用【等权、开-开、仅相邻交易日】，与引擎的成交口径一致
4. 重叠样本的 t 值一律用 Newey-West（lag = N-1）修正，不用朴素 t

只读 out/ 缓存与 out/sig_S1.npy，不碰原始数据。
"""
import os, sys, json, time
import numpy as np
import pandas as pd

BASE = r"D:/Trading/bt/astk_v1"
OUT = os.path.join(BASE, "out")
RES = os.path.join(BASE, "results")
REP = os.path.join(BASE, "reports")

WIN = 500          # 滚动分位窗口（交易日）
MINP = 250         # 最少样本
COST = 0.001
SEEDS = 5          # 随机对照的种子数


# ---------------------------------------------------------------- 工具
def nw_t(x, lag):
    """Newey-West t 值：重叠样本下朴素 t 会严重高估显著性。"""
    x = np.asarray(x, float)
    x = x[np.isfinite(x)]
    T = len(x)
    if T < 30:
        return float("nan")
    mu = x.mean()
    d = x - mu
    s = (d * d).sum() / T
    for j in range(1, lag + 1):
        w = 1.0 - j / (lag + 1.0)
        s += 2.0 * w * (d[j:] * d[:-j]).sum() / T
    var = s / T
    return float(mu / np.sqrt(var)) if var > 0 else float("nan")


def board_code(code):
    if code[:3] in ("688", "689"):
        return 1
    if code[:3] in ("300", "301"):
        return 2
    if code[0] in ("4", "8") or code[:3] == "920":
        return 3
    return 0


# ---------------------------------------------------------------- 市场日度面板
def build_daily(meta, px, cal, dates):
    N = px.shape[0]
    ns = len(meta["syms"])
    off = np.array(meta["offsets"])
    n_per = np.diff(off)
    loc = np.arange(N) - np.repeat(off[:-1], n_per)
    lsym = np.repeat(np.arange(ns), n_per)
    n_cal = len(dates)

    o = px[:, 0].astype(np.float64)
    c = px[:, 3].astype(np.float64)
    amt = px[:, 5].astype(np.float64)
    pct = px[:, 6].astype(np.float64)          # 已是收盘比价（scan 侧统一过口径）

    # 每根 bar 的涨跌停阈值
    bd = np.array([board_code(s.split("_")[0]) for s in meta["syms"]], np.int8)
    bd_bar = np.repeat(bd, n_per)
    c0 = dates.index("2020-08-24") if "2020-08-24" in dates else n_cal
    chinext = np.where(cal < c0, 0.10, 0.20)
    lim = np.select([bd_bar == 1, bd_bar == 2, bd_bar == 3],
                    [np.full(N, 0.20), chinext, np.full(N, 0.30)],
                    default=0.10)

    okbar = (c > 0) & np.isfinite(c) & (loc > 0) & np.isfinite(amt)
    liq = np.load(os.path.join(OUT, "liq_ok.npy"), mmap_mode="r")
    bc = np.bincount(cal[okbar], minlength=n_cal)
    up = np.bincount(cal[okbar & (pct > 0)], minlength=n_cal)
    dn = np.bincount(cal[okbar & (pct < 0)], minlength=n_cal)
    lu = np.bincount(cal[okbar & (pct >= lim - 0.003)], minlength=n_cal)
    ld = np.bincount(cal[okbar & (pct <= -(lim - 0.003))], minlength=n_cal)
    amt_sum = np.bincount(cal[okbar], weights=amt[okbar], minlength=n_cal)

    # 等权市场收益：只取同标的、相邻交易日
    same = lsym[1:] == lsym[:-1]
    adj = same & (np.diff(cal) == 1) & (o[1:] > 0) & (o[:-1] > 0)
    ro = o[1:] / o[:-1] - 1.0
    rc = c[1:] / c[:-1] - 1.0
    d0 = cal[:-1]

    def day_mean(x, m):
        s = np.bincount(d0[m], weights=x[m], minlength=n_cal)
        n = np.bincount(d0[m], minlength=n_cal)
        with np.errstate(invalid="ignore", divide="ignore"):
            r = np.where(n >= 50, s / np.maximum(n, 1), np.nan)
        return r, n

    rm_open, n_ew = day_mean(ro, adj)
    rm_close, _ = day_mean(rc, adj & np.isfinite(rc))
    rm_open_liq, n_ew_l = day_mean(ro, adj & liq[:-1] & liq[1:])

    df = pd.DataFrame(index=pd.Index(dates, name="date"))
    df["n_stock"] = bc
    df["lu"] = lu
    df["ld"] = ld
    df["adr"] = np.where(dn > 0, up / np.maximum(dn, 1), np.nan)
    df["lu_share"] = np.where(bc > 0, lu / np.maximum(bc, 1), np.nan)
    df["up_share"] = np.where(bc > 0, up / np.maximum(bc, 1), np.nan)
    df["amt"] = amt_sum
    df["rm_open"] = rm_open
    df["rm_close"] = rm_close
    df["n_ew"] = n_ew
    df["rm_open_liq"] = rm_open_liq
    df["n_ew_liq"] = n_ew_l

    # 等权市场指数（收盘累乘），用于位置类指标
    eqw = (1.0 + np.nan_to_num(rm_close, nan=0.0)).cumprod()
    df["eqw"] = eqw
    return df


# ---------------------------------------------------------------- 情绪变量
def add_sentiment(df):
    """四个变量，方向统一为「值越大 = 市场越热」。

    全部只用当日及之前数据；分位 = 过去 500 日内的滚动百分位。
    """
    d = df.copy()

    # 1 涨停占比（剔除「涨停、跌停同时很多」的分歧日需要另做，此处只用强度）
    v1 = pd.Series(d["lu_share"].to_numpy(), index=d.index)
    # 2 涨跌家数比 -> 取 log，压缩长尾
    adr = pd.Series(d["adr"].to_numpy(), index=d.index)
    v2 = np.log(adr.replace([np.inf, -np.inf], np.nan).clip(lower=0.05))
    # 3 成交额水平
    v3 = np.log(pd.Series(d["amt"].to_numpy(), index=d.index).replace(0, np.nan))
    # 4 位置：距 60 日高点的回撤（越接近 0 越热）
    eqw = pd.Series(d["eqw"].to_numpy(), index=d.index)
    hi60 = eqw.rolling(60, min_periods=40).max()
    v4 = eqw / hi60 - 1.0
    v4 = -v4.abs()                    # -|回撤|，越接近 0 越大 -> 统一为「越大越热」

    raw = pd.DataFrame({"lu_share": v1, "adr_log": v2, "amt_log": v3, "pos60": v4})
    # 无股票的日历日必须是 NaN：位置类指标（pos60）在空日上会算出假值，
    # 否则 p_comp 会在 2012 年之前凭空有值，虚增可用样本。
    m_act = (d["n_stock"].to_numpy() > 0)[:, None]
    raw = pd.DataFrame(np.where(m_act, raw.to_numpy(), np.nan),
                       index=raw.index, columns=raw.columns)
    cols = list(raw.columns)
    pct = raw.rolling(WIN, min_periods=MINP).rank(pct=True)
    pct.columns = ["p_" + c for c in cols]
    raw.columns = ["r_" + c for c in cols]
    d = d.join(raw).join(pct)
    d["p_comp"] = d[["p_lu_share", "p_adr_log", "p_amt_log", "p_pos60"]].mean(axis=1)

    return d


def fwd_series(df, N, col="rm_open"):
    """t 日收盘定状态；买入 t+1 开盘，卖出 t+1+N 开盘。
    R = prod_{k=t+1}^{t+N} (1+rm_open[k]) - 1
    """
    rm = df[col].to_numpy()
    n = len(rm)
    out = np.full(n, np.nan)
    for t in range(n - N - 1):
        seg = rm[t + 1:t + 1 + N]
        if np.all(np.isfinite(seg)):
            out[t] = np.prod(1.0 + seg) - 1.0
    return out


# ---------------------------------------------------------------- Q1 分位档收益
def quintile_table(df, var, N, col="rm_open", date_mask=None):
    p = df[var].to_numpy()
    f = fwd_series(df, N, col)
    m = np.isfinite(p) & np.isfinite(f)
    if date_mask is not None:
        m = m & date_mask
    bins = [(0.0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 0.8), (0.8, 1.01)]
    rows = []
    for lo, hi in bins:
        x = f[m & (p >= lo) & (p < hi)]
        rows.append(dict(lo=lo, hi=hi, n=int(len(x)),
                         mean=float(x.mean()) if len(x) else float("nan"),
                         median=float(np.median(x)) if len(x) else float("nan"),
                         win=float((x > 0).mean()) if len(x) else float("nan"),
                         nw_t=nw_t(x, N - 1)))
    allx = f[m]
    return dict(var=var, horizon=N, col=col, n=int(len(allx)),
                all_mean=float(allx.mean()), all_nw_t=nw_t(allx, N - 1), bins=rows)


# ---------------------------------------------------------------- Q2/Q3 策略闸门
def run_gates(df, gate_masks):
    sys.path.insert(0, BASE)
    os.environ["STRATEGY"] = "S1"
    os.environ["COST"] = str(COST)
    os.environ["R_BARWISE"] = "1"
    import run_backtest as rb

    meta, cal, off, sig, codes, G = rb.load()
    dates = meta["calendar_dates"]
    n_cal = len(dates)
    S1 = np.load(os.path.join(OUT, "sig_S1.npy"))

    out = {}
    t0 = time.time()
    A0, _ = rb.build(meta, cal, off, S1, codes, G, "A")
    base_mean = float(A0["ret_net"].mean())
    base_n = len(A0)
    print(f"  [base] S1 无闸门 n={base_n:,} mean={base_mean:+.4f}  {time.time()-t0:.0f}s", flush=True)

    for name, mask in gate_masks.items():
        cal_ok = np.asarray(mask, bool)
        A, st = rb.build(meta, cal, off, S1, codes, G, "A", cal_ok=cal_ok)
        if len(A) < 30:
            out[name] = dict(A_n=len(A), A_mean=float("nan"))
            continue
        # 同一闸门下的随机入场（D 组）：这是判断「beta 还是 alpha」的唯一对照
        med = int(np.median(A["hold_bars"]))
        rms = []
        Rn = 0
        for sd in range(SEEDS):
            R, _ = rb.build(meta, cal, off, S1, codes, G, "D", seed=200 + sd,
                            k_cap=25, hold=med, cal_ok=cal_ok)
            rms.append(float(R["ret_net"].mean()))
            Rn = len(R)
        # 无闸门的随机入场（同持有期）
        rms0 = []
        for sd in range(SEEDS):
            R, _ = rb.build(meta, cal, off, S1, codes, G, "D", seed=300 + sd,
                            k_cap=25, hold=med)
            rms0.append(float(R["ret_net"].mean()))

        out[name] = dict(
            A_n=int(len(A)), A_mean=float(A["ret_net"].mean()),
            A_median=float(A["ret_net"].median()), A_win=float((A["ret_net"] > 0).mean()),
            A_hold_med=float(A["hold_bars"].median()),
            gated=int(st.get("gated", 0)), keep_ratio=float(len(A) / max(1, base_n)),
            R_n=Rn, R_mean=float(np.mean(rms)), R_sd=float(np.std(rms, ddof=1)),
            R_base_mean=float(np.mean(rms0)), R_base_sd=float(np.std(rms0, ddof=1)),
        )
        d = out[name]
        print(f"  [{name}] A n={d['A_n']:,} mean={d['A_mean']:+.4f} "
              f"(Δ={d['A_mean']-base_mean:+.4f})  R={d['R_mean']:+.4f} "
              f"R_base={d['R_base_mean']:+.4f}  ΔR={d['R_mean']-d['R_base_mean']:+.4f} "
              f"  {time.time()-t0:.0f}s", flush=True)

    out["_base"] = dict(A_n=base_n, A_mean=base_mean,
                        A_median=float(A0["ret_net"].median()),
                        A_win=float((A0["ret_net"] > 0).mean()))
    return out


def main():
    t0 = time.time()
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    dates = meta["calendar_dates"]
    px = np.load(os.path.join(OUT, "px.npy"), mmap_mode="r")
    cal = np.load(os.path.join(OUT, "cal.npy"))

    print("构建日度面板 ...", flush=True)
    df = build_daily(meta, px, cal, dates)
    act = df.loc[df["n_stock"] > 0, "n_stock"]
    print("  有数据日 %d / 日历 %d；股票覆盖 %d ~ %d 只/日, 中位 %.0f"
          % (len(act), len(df), act.min(), act.max(), act.median()), flush=True)
    df = add_sentiment(df)
    df.to_csv(os.path.join(OUT, "sent_daily.csv"), encoding="utf-8")
    print("  情绪变量就绪 %.0fs" % (time.time() - t0), flush=True)

    # ---------- Q1
    q = {}
    for v in ("p_lu_share", "p_adr_log", "p_amt_log", "p_pos60", "p_comp"):
        for N in (1, 5, 10, 20):
            q["%s_H%d" % (v, N)] = quintile_table(df, v, N)
    json.dump(q, open(os.path.join(RES, "sent_quintile.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print("Q1 完成 %.0fs" % (time.time() - t0), flush=True)

    # ---------- Q2/Q3
    p = df["p_comp"].to_numpy()
    n_cal = len(dates)
    ok = np.isfinite(p)
    gates = {}
    g1 = np.zeros(n_cal, bool); g1[ok & (p < 0.8)] = True
    g2 = np.zeros(n_cal, bool); g2[ok & (p < 0.6)] = True
    g3 = np.zeros(n_cal, bool); g3[ok & (p < 0.2)] = True
    gates["G1_避开最热20%"] = g1
    gates["G2_避开最热40%"] = g2
    gates["G3_只在最冷20%"] = g3
    gp = run_gates(df, gates)
    gp["_meta"] = dict(cost=COST, seeds=SEEDS, win=WIN, minp=MINP,
                       n_days=int(n_cal), n_valid_days=int(ok.sum()),
                       sample_start=dates[int(np.where(ok)[0][0])], sample_end=dates[-1])
    json.dump(gp, open(os.path.join(RES, "sent_gate.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print("全部完成 %.0fs" % (time.time() - t0), flush=True)


if __name__ == "__main__":
    main()
