# -*- coding: utf-8 -*-
"""
回测脚本（附录 A 口径）
入场 = discT+1 开盘；T+1；涨停不买 / 跌停不卖顺延 ≤5 根；双边成本；
对照组 A/B/BM/BMED/C/D；分账 + 共享单仓；随机组 ≥50 种子。
只允许改三处：信号（scan 产出）、出场规则（exit_after）、对照组定义（GROUPS）。
"""
import os, json, time
import numpy as np
import pandas as pd

OUT = r"D:/Trading/bt/astk_v1/out"
RES = r"D:/Trading/bt/astk_v1/results"
STRATEGY = os.environ.get("STRATEGY", "S1")
COST = float(os.environ.get("COST", "0.001"))
SEEDS = int(os.environ.get("SEEDS", "50"))
BASE_HOLD = 20
MAX_DELAY = 5
WARMUP = 60

S1_WIN = 900
S2_WIN = 250
S2_DD = 0.92
S3_TGT = float(os.environ.get("S3_TGT", "1.05"))   # 1.05 = +5% 止盈；>=1.99 视为不止盈（纯时间出场）
S3_HOLD = 10
S3_SL = float(os.environ.get("S3_SL", "0.0"))   # 0 = 不止损；否则为自入场价的最大回撤阈值
S4_HOLD = 5
S4_WIN = 60
RNG = np.random.default_rng(20261205)
R_BARWISE = os.environ.get("R_BARWISE", "1") == "1"   # 随机组按 bar 数加权（与 A 的信号密度同权）


def limit_of(code, date):
    if code[:3] in ("300", "301"):
        return 0.20 if date >= "2020-08-24" else 0.10
    if code[:3] in ("688", "689"):
        return 0.20
    if code[0] in ("4", "8") or code[:3] == "920":
        return 0.30
    return 0.10


def load():
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    px = np.load(os.path.join(OUT, "px.npy"))
    cal = np.load(os.path.join(OUT, "cal.npy"))
    off = np.array(meta["offsets"], dtype=np.int64)
    sig = np.load(os.path.join(OUT, f"sig_{STRATEGY}.npy"))
    codes = [s.split("_")[0] for s in meta["syms"]]
    n = px.shape[0]
    # 全市场一次性预计算，避免 100 次随机组重复 rolling
    G = dict(o=px[:, 0].astype(np.float64), c=px[:, 3].astype(np.float64),
             pct=px[:, 6].astype(np.float64), idx=px[:, 8].astype(np.float64),
             ma10=np.full(n, np.nan), x_dn=np.zeros(n, bool))
    for i in range(len(off) - 1):
        i0, i1 = off[i], off[i + 1]
        s = pd.Series(G["c"][i0:i1])
        G["ma10"][i0:i1] = s.rolling(10).mean().to_numpy()
        up = (s.rolling(5).mean() > s.rolling(20).mean()).to_numpy()
        G["x_dn"][i0:i1] = (~up) & np.r_[False, up[:-1]]
    return meta, cal, off, sig, codes, G


def exit_after(G, i0, n, strat, b0, entry_px, gap_low):
    """e = 出场信号收盘确认 bar；e+1 开盘撮合"""
    if strat == "S1":
        hi = min(n, b0 + S1_WIN)
        m = G["x_dn"][i0 + b0:i0 + hi]
        return b0 + int(np.argmax(m)) if m.any() else -1
    if strat == "S2":
        hi = min(n, b0 + S2_WIN)
        if hi <= b0:
            return -1
        cs = G["c"][i0 + b0:i0 + hi]; ms = G["ma10"][i0 + b0:i0 + hi]
        rm = np.maximum.accumulate(cs)
        m = (cs < ms) | (cs <= S2_DD * rm)
        return b0 + int(np.argmax(m)) if m.any() else -1
    if strat == "S3":
        hi = min(n, b0 + S3_HOLD)
        cs = G["c"][i0 + b0:i0 + hi]
        m = np.asarray(cs >= entry_px * S3_TGT)
        if S3_SL > 0:
            m = m | np.asarray(cs <= entry_px * (1.0 - S3_SL))
        if m.any():
            return b0 + int(np.argmax(m))
        e = b0 + S3_HOLD - 1
        return e if e < n else -1
    if strat == "S4":
        hi = min(n, b0 + S4_WIN)
        cs = G["c"][i0 + b0:i0 + hi]
        m = (cs < gap_low) | (np.arange(len(cs)) >= S4_HOLD - 1)
        return b0 + int(np.argmax(m)) if m.any() else -1
    raise ValueError(strat)


def build(meta, cal, off, sig, codes, G, group, seed=None, k_cap=None, hold=None, allowed=None,
          cal_ok=None):
    syms = meta["syms"]; dates = meta["calendar_dates"]
    by_sym = {}
    if group in ("A", "B"):
        for s, b, cd in sig:
            by_sym.setdefault(int(s), []).append((int(b), int(cd)))
    st = dict(signals=0, taken=0, blocked=0, void=0, reject=0, gated=0)
    rows = []
    rng = np.random.default_rng(1000 + (seed if seed is not None else 0))
    sig_by_sym = np.bincount(sig[:, 0], minlength=len(syms)) if group in ("C", "D") else None
    for sid in range(len(syms)):
        i0, i1 = int(off[sid]), int(off[sid + 1]); n = i1 - i0
        if group in ("A", "B"):
            cand = sorted(by_sym.get(sid, [])); st["signals"] += len(cand)
            if cal_ok is not None and cand:
                kept = [x for x in cand if cal_ok[x[1]]]
                st["gated"] += len(cand) - len(kept)
                cand = kept
        else:
            cand = []
            if n > WARMUP + 30:
                if allowed is None:
                    pool = np.arange(WARMUP, n - 1)
                else:
                    pool = np.where(allowed[i0:i1])[0]
                    pool = pool[(pool >= WARMUP) & (pool < n - 1)]
                if len(pool):
                    if R_BARWISE and k_cap:
                        # 与 A 的信号密度同权：按「有效 bar 数」等比例抽样；
                        # 且改为时间分层（等距 + 随机抖动），使入场点在时间上均匀铺开、
                        # 彼此不重叠——否则密集抽样会有约 20% 入场点被「上笔未平仓」挡掉，
                        # 产生与市场无关的样本选择偏差。
                        k = max(1, int(round(k_cap * len(pool) / 1000.0)))
                        k = min(k, max(1, len(pool) // 20))
                        step = len(pool) / k
                        pos = ((np.arange(k) + rng.random()) * step).astype(np.int64)
                        bl = pool[np.minimum(pos, len(pool) - 1)]
                    else:
                        k = min(int(sig_by_sym[sid]), k_cap) if k_cap else len(pool)
                        bl = rng.choice(pool, size=k, replace=len(pool) < k)
                    cand = sorted((int(b), int(cal[i0 + b])) for b in bl)
                    if cal_ok is not None and cand:
                        kept = [x for x in cand if cal_ok[x[1]]]
                        st["gated"] += len(cand) - len(kept)
                        cand = kept
        if not cand:
            continue
        last_exit = -1
        for dbar, dcal in cand:
            b = dbar + 1
            if b <= last_exit:
                st["blocked"] += 1; continue
            ebar, okE = -1, False
            for k in range(MAX_DELAY + 1):
                bb = b + k
                if bb >= n:
                    break
                lim = limit_of(codes[sid], dates[int(cal[i0 + bb])])
                if G["pct"][i0 + bb] < lim - 0.003:
                    ebar, okE = bb, True; break
            if not okE:
                st["reject" if b < n else "void"] += 1; continue
            if group in ("B", "D"):
                hh = hold if hold is not None else BASE_HOLD
                e = ebar + hh - 1
                if e >= n:
                    st["void"] += 1; continue
            else:
                gap_low = G["c"][i0 + dbar - 1] if dbar >= 1 else G["c"][i0 + dbar]
                e = exit_after(G, i0, n, STRATEGY, ebar, G["o"][i0 + ebar], gap_low)
                if e < 0 or e < ebar:
                    st["void"] += 1; continue
            xbar, okX = -1, False
            for k in range(MAX_DELAY + 1):
                bb = e + 1 + k
                if bb >= n:
                    break
                if G["pct"][i0 + bb] > -(limit_of(codes[sid], dates[int(cal[i0 + bb])]) - 0.003):
                    xbar, okX = bb, True; break
            if not okX:
                st["void"] += 1; continue
            if xbar <= ebar:
                st["void"] += 1; continue
            ep, xp = G["o"][i0 + ebar], G["o"][i0 + xbar]
            ret_px = xp / ep - 1.0
            adj = lambda j: G["idx"][i0 + j] * G["o"][i0 + j] / G["c"][i0 + j]
            ret_idx = adj(xbar) / adj(ebar) - 1.0
            rows.append((syms[sid], STRATEGY, group, seed, ebar, xbar, int(dbar),
                         int(cal[i0 + ebar]), int(cal[i0 + xbar]), float(ep), float(xp),
                         float(ret_px), float(ret_idx), int(xbar - ebar)))
            st["taken"] += 1
            last_exit = xbar
    df = pd.DataFrame(rows, columns=["sym", "strategy", "group", "seed", "entry_bar", "exit_bar", "discT",
                                     "entry_calid", "exit_calid", "entry_px", "exit_px",
                                     "ret_px", "ret_idx", "hold_bars"])
    df["ret_net"] = (1 + df["ret_px"]) * (1 - COST) - 1
    return df, st


def stats_block(df, col="ret_net"):
    if len(df) == 0:
        return dict(n=0)
    r = df[col].to_numpy()
    hold = df["hold_bars"].to_numpy()
    w = r[r > 0]; l = r[r <= 0]
    mon = df["entry_calid"].to_numpy() // 21
    rw = r.copy()
    for m in np.unique(mon):
        ix = mon == m
        if ix.sum() >= 30:
            lo, hi = np.quantile(r[ix], 0.005), np.quantile(r[ix], 0.995)
            rw[ix] = np.clip(r[ix], lo, hi)
    hw = hold[r > 0]; hl = hold[r <= 0]
    s = dict(n=int(len(r)), mean=float(r.mean()), mean_w=float(rw.mean()),
             median=float(np.median(r)), win=float((r > 0).mean()),
             payoff=float(w.mean() / abs(l.mean())) if len(l) and len(w) and l.mean() != 0 else float("nan"),
             q05=float(np.quantile(r, 0.05)), maxloss=float(r.min()),
             hold_med=float(np.median(hold)),
             hold_win_med=float(np.median(hw)) if len(hw) else float("nan"),
             hold_loss_med=float(np.median(hl)) if len(hl) else float("nan"),
             top5_share=float(np.sort(r)[-5:].sum() / r.sum()) if r.sum() != 0 and len(r) >= 5 else float("nan"),
             n_sym=int(df["sym"].nunique()))
    yrs = pd.Series(df["entry_calid"].to_numpy() // 252).value_counts()
    s["max_year_share"] = float(yrs.max() / len(df)); s["n_years"] = int(len(yrs))
    return s


def cagr_block(df):
    out = []
    for sym, g in df.groupby("sym", sort=False):
        eq = float((1 + g["ret_net"]).prod())
        span = int(g["exit_calid"].iloc[-1] - g["entry_calid"].iloc[0]) + 1
        if span >= 250 and len(g) >= 2 and eq > 0:
            out.append(eq ** (252.0 / span) - 1)
    if not out:
        return dict(n_sym=0, cagr_med=float("nan"), cagr_mean=float("nan"))
    a = np.array(out)
    return dict(n_sym=len(a), cagr_med=float(np.median(a)), cagr_mean=float(a.mean()))


def shared_account(df):
    if len(df) == 0:
        return dict(n=0)
    d = df.sort_values(["entry_calid", "entry_bar", "sym"], kind="mergesort")
    ec = d["entry_calid"].to_numpy(); xc = d["exit_calid"].to_numpy()
    ret = d["ret_net"].to_numpy()
    eq = 1.0; last = -1; curve = []; taken = 0; blocked = 0
    for i in range(len(d)):
        if ec[i] <= last:
            blocked += 1; continue
        eq *= (1 + ret[i]); last = xc[i]; curve.append(eq); taken += 1
    c = np.array(curve); c = c[c > 0]
    peak = np.maximum.accumulate(c)
    mdd = float((c / peak - 1).min()) if len(c) else float("nan")
    yrs = max(1e-9, (ec[-1] - ec[0]) / 252.0)
    return dict(n=taken, blocked=int(blocked), equity=float(eq),
                cagr=float(eq ** (1 / yrs) - 1) if eq > 0 else -1.0, mdd=mdd,
                blocked_share=float(blocked / len(d)))


def bm(meta, off, G, A, n_draws=100):
    """同一入场点，持有期从 A 分布随机抽 n_draws 次取均值"""
    if len(A) == 0:
        return A.copy(), A.copy()
    codes = [s.split("_")[0] for s in meta["syms"]]
    sid_of = {s: i for i, s in enumerate(meta["syms"])}
    sid = np.array([sid_of[s] for s in A["sym"]], dtype=np.int64)
    g0 = off[sid] + A["entry_bar"].to_numpy()
    gmax = off[sid + 1] - 1
    op = G["o"]
    pool = A["hold_bars"].to_numpy()
    acc = np.zeros(len(A)); rng = np.random.default_rng(7)
    for _ in range(n_draws):
        h = rng.choice(pool, size=len(A))
        acc += op[np.minimum(g0 + h, gmax)] / op[g0] - 1.0
    bmd = A.copy(); bmd["ret_px"] = acc / n_draws
    bmd["ret_net"] = (1 + bmd["ret_px"]) * (1 - COST) - 1
    hm = int(np.median(pool))
    bme = A.copy(); bme["ret_px"] = op[np.minimum(g0 + hm, gmax)] / op[g0] - 1.0
    bme["hold_bars"] = hm
    bme["ret_net"] = (1 + bme["ret_px"]) * (1 - COST) - 1
    return bmd, bme


def paired_t(a, b):
    m = a[["sym", "entry_bar", "ret_net"]].merge(b[["sym", "entry_bar", "ret_net"]],
                                                 on=["sym", "entry_bar"], suffixes=("_a", "_b"))
    if len(m) < 30:
        return dict(n=int(len(m)), t=None, diff=None)
    d = m["ret_net_a"].to_numpy() - m["ret_net_b"].to_numpy()
    sd = d.std(ddof=1)
    return dict(n=int(len(d)), t=float(d.mean() / (sd / np.sqrt(len(d)))) if sd > 0 else None,
                diff=float(d.mean()), hit=float((d > 0).mean()), paired=True)


def welch_t(a, b):
    x, y = a["ret_net"].to_numpy(), b["ret_net"].to_numpy()
    if len(x) < 30 or len(y) < 30:
        return dict(n=int(len(x) + len(y)), t=None, diff=None, paired=False)
    v = x.var(ddof=1) / len(x) + y.var(ddof=1) / len(y)
    return dict(n=int(len(x) + len(y)),
                t=float((x.mean() - y.mean()) / np.sqrt(v)) if v > 0 else None,
                diff=float(x.mean() - y.mean()), paired=False)


def seed_pool(lst):
    keys = [k for k in lst[0] if isinstance(lst[0][k], (int, float))] if lst else []
    out = {"n_seeds": len(lst)}
    for k in keys:
        v = np.array([x.get(k, np.nan) for x in lst], float)
        out[k] = float(np.nanmean(v)); out[k + "_sd"] = float(np.nanstd(v))
    return out


def main():
    os.makedirs(RES, exist_ok=True)
    t0 = time.time()
    meta, cal, off, sig, codes, G = load()
    print(f"[{STRATEGY}] signals={len(sig):,} syms={len(meta['syms'])} COST={COST} SEEDS={SEEDS} "
          f"load={time.time()-t0:.0f}s", flush=True)

    A, stA = build(meta, cal, off, sig, codes, G, "A")
    B, _ = build(meta, cal, off, sig, codes, G, "B")
    BMd, BMEd = bm(meta, off, G, A)
    print(f"  A n={len(A)} {stA}", flush=True)

    med_hold = int(np.median(A["hold_bars"])) if len(A) else BASE_HOLD
    R_parts = []
    for sd in range(10):
        Rp, _ = build(meta, cal, off, sig, codes, G, "D", seed=100 + sd, k_cap=25, hold=med_hold)
        R_parts.append(Rp)
    R = pd.concat(R_parts, ignore_index=True)
    R_seed_means = [float(x["ret_net"].mean()) for x in R_parts]
    print(f"  R(随机入场+固定{med_hold}根, 10种子合并) n={len(R)} "
          f"seed均值={np.mean(R_seed_means):.5f}±{np.std(R_seed_means, ddof=1):.5f}", flush=True)

    sc, sd = [], []
    C0 = D0 = None
    for s in range(SEEDS):
        C, _ = build(meta, cal, off, sig, codes, G, "C", seed=s, k_cap=25)
        D, _ = build(meta, cal, off, sig, codes, G, "D", seed=s, k_cap=25)
        sc.append(stats_block(C)); sd.append(stats_block(D))
        if s == 0:
            C0, D0 = C, D
    print(f"  random groups done {time.time()-t0:.0f}s", flush=True)

    groups = dict(A=stats_block(A), B=stats_block(B), BM=stats_block(BMd), BMED=stats_block(BMEd),
                  C=seed_pool(sc), D=seed_pool(sd), R=stats_block(R),
                  R_seed=dict(mean=float(np.mean(R_seed_means)), sd=float(np.std(R_seed_means, ddof=1)),
                              min=float(np.min(R_seed_means)), max=float(np.max(R_seed_means))))
    tests = dict(A_vs_B=paired_t(A, B), A_vs_BM=paired_t(A, BMd), A_vs_BMED=paired_t(A, BMEd),
                 A_vs_C=welch_t(A, C0), A_vs_D=welch_t(A, D0), A_vs_R=welch_t(A, R))
    port = dict(split_account=cagr_block(A), shared_A=shared_account(A), shared_B=shared_account(B),
                shared_BM=shared_account(BMd))
    chk = dict(price_vs_idx_maxdev=float(np.abs(A["ret_px"] - A["ret_idx"]).max()) if len(A) else None,
               same_day_trades=int((A["exit_bar"] <= A["entry_bar"]).sum()) if len(A) else 0,
               min_hold=int(A["hold_bars"].min()) if len(A) else None,
               entry_is_discT_plus1=float((A["entry_bar"] - A["discT"] == 1).mean()) if len(A) else None,
               acct_identity=(len(sig) == stA["taken"] + stA["blocked"] + stA["void"] + stA["reject"]))
    summary = dict(strategy=STRATEGY, cost=COST, seeds=SEEDS,
                   universe=dict(n_symbols=len(meta["syms"]), n_bars=int(meta["n_bars"])),
                   period=dict(first=str(meta["calendar_dates"][int(A["entry_calid"].min())]) if len(A) else None,
                               last=str(meta["calendar_dates"][int(A["exit_calid"].max())]) if len(A) else None),
                   signals=stA, groups=groups, tests=tests, portfolio=port, checks=chk)
    with open(os.path.join(RES, f"summary_{STRATEGY}_{COST:.4f}.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=1)
    keep = ["sym", "strategy", "group", "discT", "entry_bar", "exit_bar", "entry_calid", "exit_calid",
            "entry_px", "exit_px", "ret_px", "ret_idx", "ret_net", "hold_bars"]
    for g, d in (("A", A), ("B", B), ("BM", BMd), ("BMED", BMEd)):
        d[keep].to_csv(os.path.join(RES, f"trades_{STRATEGY}_{g}_{COST:.4f}.csv"),
                       index=False, encoding="utf-8-sig")
    print(f"  saved {time.time()-t0:.0f}s")
    for g in ("A", "B", "BM", "BMED", "C", "D", "R"):
        x = groups[g]
        print(f"  {g:5s} n={int(x.get('n',0)):7d} mean={x.get('mean',float('nan')):.4f} "
              f"med={x.get('median',float('nan')):.4f} win={x.get('win',float('nan')):.3f}")
    print("  tests:", {k: (v.get("t"), v.get("n")) for k, v in tests.items()})


if __name__ == "__main__":
    main()
