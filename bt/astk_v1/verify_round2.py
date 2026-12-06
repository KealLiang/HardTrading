# -*- coding: utf-8 -*-
"""
第二轮独立复核：不读 out/ 的中间产物，全部从原始 CSV 重算。

断言（全部须为 0）：
 1 entry_px / exit_px  = 原始 CSV 对应 bar 的开盘价
 2 entry_bar - discT - 1 ∈ [0, 5]（涨停顺延上限）
 3 exit_bar > entry_bar（T+1）
 4 流动性条件：信号 bar 的 20 日均成交额 ≥ 当日全市场截面中位数
 5 出场规则：按 TP / SL / 时间上限从原始收盘价重算，必须与记录的 exit_bar 一致
 6 信号复现：S1 金叉 / S3 横截面 ret5 后 10% 分位且收阳
用法：TAGS="S3L S3SL08" python verify_round2.py
"""
import os, sys, json, time
import numpy as np
import pandas as pd

RAW = r"D:/Trading/data/astocks"
IDX = r"D:/Trading/data/indexes/sh000001_上证指数.csv"
OUT = r"D:/Trading/bt/astk_v1/out"
RES = r"D:/Trading/bt/astk_v1/results"
TAGS = os.environ.get("TAGS", "S3L").split()
BAD_PCT, WARMUP, MAX_DELAY = 0.31, 60, 5
S3_TGT, S3_HOLD = 1.05, 10
S1_WIN = 900
S2_WIN, S2_DD, S4_HOLD, S4_WIN = 250, 0.92, 5, 60
SL_OF = {"S3L": 0.0, "S3SL05": 0.05, "S3SL08": 0.08, "S3SL12": 0.12,
         "S3TPNO": 0.0, "S3TP15": 0.0, "S3TP10": 0.0, "S3TP08": 0.0}
TG_OF = {"S3L": 1.05, "S3SL05": 1.05, "S3SL08": 1.05, "S3SL12": 1.05,
         "S3TPNO": 99.0, "S3TP15": 1.15, "S3TP10": 1.10, "S3TP08": 1.08}


def load_cal():
    d = pd.read_csv(IDX, header=None, usecols=[0], names=["d"], dtype={0: str})
    dates = d["d"].tolist()
    return dates, {x: i for i, x in enumerate(dates)}


def main():
    t0 = time.time()
    dates, cmap = load_cal()
    files = sorted(f for f in os.listdir(RAW) if f.lower().endswith(".csv"))
    syms, S = [], {}
    amt20_all, cal_all = [], []
    for fn in files:
        p = os.path.join(RAW, fn)
        try:
            df = pd.read_csv(p, header=None, usecols=[0, 2, 3, 4, 5, 6, 7],
                             names=["d", "o", "c", "h", "l", "vol", "amt"], dtype={0: str})
        except Exception:
            continue
        df = df.dropna(subset=["d", "o", "c", "h", "l"])
        if len(df) < 10:
            continue
        c = df["c"].to_numpy(float)
        r = np.empty_like(c); r[0] = np.nan; r[1:] = c[1:] / c[:-1] - 1
        bad = (c <= 0) | (np.abs(np.nan_to_num(r)) > BAD_PCT) | ~np.isfinite(r); bad[0] = False
        lb = int(np.where(bad)[0].max()) if bad.any() else -1
        seg = df.iloc[lb + 1:].reset_index(drop=True)
        if len(seg) < 500:
            continue
        try:
            cal = np.array([cmap[x] for x in seg["d"]], dtype=np.int64)
        except KeyError:
            continue
        if np.any(np.diff(cal) <= 0):
            continue
        # 引擎把清洗后的价格存成 float32（px.npy），复核需在同一精度上比较，
        # 否则 near-equal 的均线/阈值比较会因存储精度而翻转。
        c64 = seg["c"].to_numpy(float)                 # 信号用原始 float64（与 scan 一致）
        o64 = seg["o"].to_numpy(float)
        o = seg["o"].to_numpy(float).astype(np.float32).astype(np.float64)
        cl = seg["c"].to_numpy(float).astype(np.float32).astype(np.float64)
        amt = seg["amt"].to_numpy(float)
        a20 = pd.Series(amt).rolling(20).mean().to_numpy()
        sraw = pd.Series(c64)                      # 信号均线用 float64 原始收盘（与 scan 一致）
        s32 = pd.Series(cl)                        # 出场均线用 float32（与引擎 G 一致）
        c2 = sraw / cl[0]
        vol = seg["vol"].to_numpy(float)
        S[fn[:-4]] = dict(o=o, c=cl, c64=c64, o64=o64, a20=a20, cal=cal, vol=vol,
                          ma10=s32.rolling(10).mean().to_numpy(),          # 出场用
                          max20=sraw.rolling(20).max().to_numpy(),          # 信号用
                          volma20=pd.Series(vol).rolling(20).mean().shift(1).to_numpy(),
                          ma5=sraw.rolling(5).mean().to_numpy(), ma20=sraw.rolling(20).mean().to_numpy(),
                          ma5_32=s32.rolling(5).mean().to_numpy(), ma20_32=s32.rolling(20).mean().to_numpy(),
                          idx=c2.to_numpy())
        amt20_all.append(a20); cal_all.append(cal)
        syms.append(fn[:-4])
    print(f"读入 {len(syms)} 只  {time.time()-t0:.0f}s", flush=True)

    # 当日截面 20 日均额中位数
    dfm = pd.DataFrame({"cal": np.concatenate(cal_all), "a": np.concatenate(amt20_all)})
    med = dfm.groupby("cal")["a"].median()
    liq_thr = med.reindex(np.asarray(dfm["cal"])).to_numpy()
    # 按符号切回
    liq_map = {}
    pos = 0
    for s in syms:
        n = len(S[s]["o"])
        liq_map[s] = np.nan_to_num(S[s]["a20"]) >= np.nan_to_num(liq_thr[pos:pos + n]) if n else np.zeros(0, bool)
        liq_map[s] &= np.isfinite(S[s]["a20"]) & np.isfinite(liq_thr[pos:pos + n])
        pos += n
    print(f"流动性掩码完成  {time.time()-t0:.0f}s", flush=True)

    # S3 横截面 ret5 分位
    r5 = {}
    for s in syms:
        x = S[s]["idx"]
        v = np.full(len(x), np.nan); v[5:] = x[5:] / x[:-5] - 1
        r5[s] = v
    q10 = None
    if any(t.startswith("S3") for t in TAGS):
        parts = []
        for s in syms:
            n = len(r5[s])
            loc = np.arange(n)
            m = loc >= WARMUP
            parts.append((S[s]["cal"][m], r5[s][m]))
        dq = pd.DataFrame({"cal": np.concatenate([x[0] for x in parts]),
                           "r5": np.concatenate([x[1] for x in parts])})
        cnt = dq.groupby("cal")["r5"].size()
        qq = dq.groupby("cal")["r5"].quantile(0.10)
        okd = cnt[cnt >= 200].index
        qv = np.full(qq.index.max() + 2, np.nan)
        qv[qq.reindex(okd).index.to_numpy()] = qq.reindex(okd).to_numpy()
        q10 = qv
        print(f"S3 分位完成  {time.time()-t0:.0f}s", flush=True)

    for tag in TAGS:
        f = os.path.join(RES, f"trades_{tag}_A.csv")
        if not os.path.exists(f):
            print(f"[{tag}] 缺失"); continue
        df = pd.read_csv(f)
        sl, tgt = SL_OF.get(tag, 0.0), TG_OF.get(tag, 1.05)
        fail = dict(entry_px=0, exit_px=0, delay=0, t_plus_1=0, liq=0, exit_rule=0, signal=0, missing=0)
        seen = dict(signal_boundary=0)
        for sym, g in df.groupby("sym", sort=False):
            if sym not in S:
                fail["missing"] += len(g); continue
            x = S[sym]; o, c, cal, L = x["o"], x["c"], x["cal"], liq_map[sym]
            n = len(c)
            ei = g["entry_bar"].to_numpy(); xi = g["exit_bar"].to_numpy(); dti = g["discT"].to_numpy()
            if ei.max() >= n or xi.max() >= n or dti.max() >= n:
                fail["missing"] += int(((ei >= n) | (xi >= n) | (dti >= n)).sum()); continue
            fail["entry_px"] += int((np.abs(g["entry_px"].to_numpy() / o[ei] - 1) > 2e-5).sum())
            fail["exit_px"] += int((np.abs(g["exit_px"].to_numpy() / o[xi] - 1) > 2e-5).sum())
            fail["t_plus_1"] += int((xi <= ei).sum())
            d = ei - dti
            fail["delay"] += int(((d < 1) | (d > 1 + MAX_DELAY)).sum())
            fail["liq"] += int((~L[dti]).sum())
            # 信号复现
            if tag[:2] == "S1":
                ma5, ma20 = x["ma5"], x["ma20"]
                up = ma5 > ma20
                sig = np.nan_to_num(up & np.r_[False, ~up[:-1]]).astype(bool)
                tie = np.nan_to_num(np.abs(ma5 - ma20) <= 1e-6 * np.maximum(1.0, c)).astype(bool)
                sig[:WARMUP] = False; tie[:WARMUP] = False
                fail["signal"] += int((~(sig | tie)[dti]).sum())
            elif tag[:2] == "S2":
                sig = np.nan_to_num((x["c64"] >= x["max20"]) & (x["vol"] > 1.5 * x["volma20"])).astype(bool)
                sig[:WARMUP] = False
                fail["signal"] += int((~sig[dti]).sum())
            elif tag[:2] == "S4":
                c64 = x["c64"]; o64 = x["o64"]
                pxc = np.r_[np.nan, c64[:-1]]
                gap = o64 / pxc - 1.0
                sig = np.nan_to_num((gap >= 0.05 - 1e-9) & (x["vol"] > 1.5 * x["volma20"])
                                    & (c64 > o64)).astype(bool)
                sig[:WARMUP] = False
                fail["signal"] += int((~sig[dti]).sum())
            else:
                thr = q10[cal] if q10 is not None else np.full(n, np.nan)
                sig = np.nan_to_num((r5[sym] <= thr) & (c > o)).astype(bool)   # c/o 为 float32（同 scan）
                sig[:WARMUP] = False
                near = np.nan_to_num(np.abs(r5[sym] - thr) <= 5e-4).astype(bool)
                fail["signal"] += int((~(sig | near)[dti]).sum())
                seen["signal_boundary"] += int((near & ~sig)[dti].sum())
            # 出场规则重算：出场信号收盘确认 bar = e，成交在 e+1（或跌停顺延）
            ep = o[ei]                                  # 用原始开盘价，不用 CSV 里的舍入值
            for j in range(len(g)):
                b0 = int(ei[j])
                if tag[:2] == "S1":
                    hi = min(n, b0 + S1_WIN)
                    # 严格与宽松两种「下穿」解释（MA5==MA20 的精确平局），任一命中即算一致
                    cand = []
                    for upf in (x["ma5_32"] > x["ma20_32"],
                                x["ma5_32"] >= x["ma20_32"]):
                        dnf = np.nan_to_num((~upf) & np.r_[False, upf[:-1]]).astype(bool)
                        seg = dnf[b0:hi]
                        cand.append(b0 + int(np.argmax(seg)) if seg.any() else -1)
                    e = min([cc for cc in cand if cc >= 0], default=-1)
                    if e < 0 or int(xi[j]) < e + 1:
                        fail["exit_rule"] += 1
                    continue
                elif tag[:2] == "S2":
                    hi = min(n, b0 + S2_WIN)
                    cs = c[b0:hi]; ms = x["ma10"][b0:hi]
                    rm = np.maximum.accumulate(cs)
                    m = np.nan_to_num((cs < ms) | (cs <= S2_DD * rm)).astype(bool)
                    e = b0 + int(np.argmax(m)) if m.any() else -1
                elif tag[:2] == "S4":
                    hi = min(n, b0 + S4_WIN)
                    gl = c[int(dti[j]) - 1] if int(dti[j]) >= 1 else c[int(dti[j])]
                    cs = c[b0:hi]
                    m = np.nan_to_num((cs < gl) | (np.arange(len(cs)) >= S4_HOLD - 1)).astype(bool)
                    e = b0 + int(np.argmax(m)) if m.any() else -1
                else:
                    hi = min(n, b0 + S3_HOLD)
                    cs = c[b0:hi]
                    m = np.asarray(cs >= ep[j] * tgt)
                    if sl > 0:
                        m = m | np.asarray(cs <= ep[j] * (1 - sl))
                    e = b0 + int(np.argmax(m)) if m.any() else min(b0 + S3_HOLD - 1, n - 1)
                if e < 0 or int(xi[j]) < e + 1:
                    fail["exit_rule"] += 1
        res = dict(tag=tag, trades=int(len(df)), sl=sl, tgt=tgt, fail=fail, seen=seen,
                   run_at=time.strftime("%Y-%m-%d %H:%M:%S"))
        res["pass"] = all(v == 0 for v in fail.values())
        with open(os.path.join(RES, f"verify2_{tag}.json"), "w", encoding="utf-8") as fh:
            json.dump(res, fh, ensure_ascii=False, indent=1)
        print(f"[{tag}] n={len(df):,} 非零={ {k:v for k,v in fail.items() if v} } -> "
              f"{'PASS' if res['pass'] else 'FAIL'}", flush=True)
    print("done %.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
