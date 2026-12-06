# -*- coding: utf-8 -*-
"""
扫描脚本 · 阶段一：全市场日线清洗 + 信号生成
口径见 D:/Trading/docs/策略回测通用规约.md 附录 A
产出：out/px.npy / out/cal.npy / out/meta.json / out/sig_<S>.npy

只读原始数据，清洗产物另存 out/；原始文件零改写。
信号只输出 §2.1 要求的 readyK / discT —— 本引擎全部为 bar 收盘确认，故 readyK == discT，lag 恒为 0。
"""
import os, sys, json, time
import numpy as np
import pandas as pd

RAW = r"D:/Trading/data/astocks"
IDX = r"D:/Trading/data/indexes/sh000001_上证指数.csv"
OUT = r"D:/Trading/bt/astk_v1/out"

PX_COLS = ["o", "h", "l", "c", "vol", "amt", "pct", "ret5", "idx"]
WARMUP = 60          # 60 根足够覆盖 ma20 / max20 / ret5 / volma20
LOT = 100
BAD_PCT = 0.31       # §1 标的刻度门禁：单根 |涨跌幅| > 31% 先怀疑刻度


def load_calendar():
    d = pd.read_csv(IDX, header=None, usecols=[0], names=["d"], dtype={0: str})
    dates = d["d"].tolist()
    return dates, {x: i for i, x in enumerate(dates)}


def build():
    dates, cmap = load_calendar()
    files = sorted(f for f in os.listdir(RAW) if f.lower().endswith(".csv"))
    px_chunks, cal_chunks, offsets = [], [], [0]
    sig = {k: [] for k in ("S1", "S2", "S4")}
    meta_rows = []
    qc_pct_dev, qc_n = [], 0
    qc_badbars = []

    t0 = time.time()
    for n_file, fn in enumerate(files):
        p = os.path.join(RAW, fn)
        try:
            df = pd.read_csv(p, header=None, usecols=[0, 2, 3, 4, 5, 6, 7, 9],
                             names=["d", "o", "c", "h", "l", "vol", "amt", "pct"],
                             dtype={0: str})
        except Exception as e:
            meta_rows.append((fn, 0, "read_error", str(e)[:60]))
            continue
        if len(df) < 10:
            meta_rows.append((fn, len(df), "empty", ""))
            continue
        df = df.dropna(subset=["d", "o", "c", "h", "l"])
        if len(df) < 10:
            meta_rows.append((fn, len(df), "nan", ""))
            continue

        c = df["c"].to_numpy(np.float64)
        pct = df["pct"].to_numpy(np.float64) / 100.0
        # ---- §1 门禁：裁掉最后一个塌陷点（负价 / 单根越限 / 拆股折算跳变）
        with np.errstate(divide="ignore", invalid="ignore"):
            r = np.empty_like(c)
            r[0] = np.nan
            r[1:] = c[1:] / c[:-1] - 1.0
        bad = (c <= 0) | (np.abs(np.nan_to_num(r, nan=0.0)) > BAD_PCT) | ~np.isfinite(r)
        bad[0] = False
        last_bad = int(np.where(bad)[0].max()) if bad.any() else -1
        seg = df.iloc[last_bad + 1:]
        n = len(seg)
        if n < 500:
            meta_rows.append((fn, n, "short_after_trim", f"last_bad={last_bad}"))
            continue

        seg = seg.reset_index(drop=True)
        dts = seg["d"].tolist()
        try:
            cal = np.array([cmap[x] for x in dts], dtype=np.int64)
        except KeyError:
            meta_rows.append((fn, n, "date_off_calendar", ""))
            continue
        if np.any(np.diff(cal) <= 0):
            meta_rows.append((fn, n, "date_not_monotonic", ""))
            continue

        o = seg["o"].to_numpy(np.float64)
        h = seg["h"].to_numpy(np.float64)
        lo = seg["l"].to_numpy(np.float64)
        cl = seg["c"].to_numpy(np.float64)
        vol = seg["vol"].to_numpy(np.float64)
        amt = seg["amt"].to_numpy(np.float64)
        pc_col = seg["pct"].to_numpy(np.float64) / 100.0

        # 复权一致性验收：第 9 列 vs 收盘比价；实测该列在个别 bar 上是错的，
        # 因此引擎统一改用「收盘比价」作为涨跌幅，第 9 列只作 QC 对照。
        with np.errstate(divide="ignore", invalid="ignore"):
            rr = np.empty_like(cl); rr[0] = np.nan; rr[1:] = cl[1:] / cl[:-1] - 1.0
        dev = np.abs(rr - pc_col)
        ok = np.isfinite(dev) & (cl > 0)
        if ok.sum() > 50:
            qc_pct_dev.append(float(np.nanmedian(dev[ok])))
            qc_n += max(0, int(np.median(dev[ok]) > 1e-3) - 0)
            qc_badbars.append(int((np.abs(np.nan_to_num(dev)) > 0.02).sum()))
        pc = np.nan_to_num(rr, nan=0.0)

        idx = np.cumprod(1.0 + pc)
        idx = idx / idx[0]

        s = pd.Series(cl)
        ma5 = s.rolling(5).mean().to_numpy()
        ma10 = s.rolling(10).mean().to_numpy()
        ma20 = s.rolling(20).mean().to_numpy()
        max20 = s.rolling(20).max().to_numpy()
        vs = pd.Series(vol)
        volma20 = vs.rolling(20).mean().shift(1).to_numpy()      # 不含当日
        ret5 = (pd.Series(idx) / pd.Series(idx).shift(5) - 1.0).to_numpy()

        blk = np.empty((n, len(PX_COLS)), np.float32)
        blk[:, 0] = o; blk[:, 1] = h; blk[:, 2] = lo; blk[:, 3] = cl
        blk[:, 4] = vol; blk[:, 5] = amt; blk[:, 6] = pc
        blk[:, 7] = ret5; blk[:, 8] = idx
        px_chunks.append(blk)
        cal_chunks.append(cal.astype(np.int32))
        offsets.append(offsets[-1] + n)

        sid = len(offsets) - 2
        with np.errstate(invalid="ignore"):
            up = ma5 > ma20
            x_up = up & ~np.r_[False, up[:-1]]
            brk = (cl >= max20) & (vol > 1.5 * volma20)
            pxc = np.r_[np.nan, cl[:-1]]
            gap = (o / pxc - 1.0) >= 0.05
            gapok = gap & (vol > 1.5 * volma20) & (cl > o) & np.isfinite(gap)
            x_dn = (~up) & np.r_[False, up[:-1]]
        valid = np.zeros(n, bool); valid[WARMUP:] = True
        for key, mask in (("S1", x_up), ("S2", brk), ("S4", gapok)):
            m = np.where(mask & valid)[0]
            if len(m):
                sig[key].append(np.c_[np.full(len(m), sid, np.int32), m.astype(np.int32),
                                      cal[m].astype(np.int32)])

        # 额外向量留给回测（不落盘，回测侧自行重算，保证复核独立性）
        meta_rows.append((fn, n, "ok", f"last_bad={last_bad};start={dts[0]};end={dts[-1]}"))

        if (n_file + 1) % 500 == 0:
            print(f"  scanned {n_file+1}/{len(files)}  bars={offsets[-1]:,}  {time.time()-t0:.0f}s", flush=True)

    px = np.concatenate(px_chunks, axis=0)
    cal = np.concatenate(cal_chunks)
    off = np.array(offsets, dtype=np.int64)
    np.save(os.path.join(OUT, "px.npy"), px)
    np.save(os.path.join(OUT, "cal.npy"), cal)

    mdf = pd.DataFrame(meta_rows, columns=["file", "n", "status", "note"])
    mdf.to_csv(os.path.join(OUT, "file_status.csv"), index=False, encoding="utf-8-sig")

    syms = [f[:-4] for f in mdf.loc[mdf.status == "ok", "file"].tolist()]
    meta = dict(n_symbols=len(syms), n_bars=int(px.shape[0]), syms=syms,
                offsets=off.tolist(), px_cols=PX_COLS, warmup=WARMUP,
                calendar_dates=dates, bad_pct=BAD_PCT)
    with open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)

    for key in ("S1", "S2", "S4"):
        arr = np.concatenate(sig[key], axis=0) if sig[key] else np.zeros((0, 3), np.int32)
        np.save(os.path.join(OUT, f"sig_{key}.npy"), arr)
        print(f"  sig_{key}: {len(arr):,}")

    print("status:", mdf.status.value_counts().to_dict())
    print("第9列 vs 收盘比价: 中位偏差 %.2e, 偏差>2pp 的 bar 合计 %d"
          % (np.median(qc_pct_dev) if qc_pct_dev else -1, sum(qc_badbars)))
    return meta


def build_s3(meta):
    """S3 短期反转：ret5 全市场后 10% 且当日收阳。横截面分位必须按当日截面算。"""
    px = np.load(os.path.join(OUT, "px.npy"), mmap_mode="r")
    cal = np.load(os.path.join(OUT, "cal.npy"), mmap_mode="r")
    off = np.array(meta["offsets"], dtype=np.int64)
    ret5 = np.asarray(px[:, 7])
    c = np.asarray(px[:, 3]); o = np.asarray(px[:, 0])
    bar_local = np.zeros(len(cal), np.int32)
    for i in range(len(off) - 1):
        bar_local[off[i]:off[i + 1]] = np.arange(off[i + 1] - off[i])
    valid = bar_local >= WARMUP
    df = pd.DataFrame({"cal": np.asarray(cal)[valid], "r5": ret5[valid]})
    q10 = df.groupby("cal")["r5"].quantile(0.10)
    cnt = df.groupby("cal")["r5"].size()
    ok_days = cnt[cnt >= 200].index
    qmap = q10.reindex(ok_days)
    qv = np.full(cal.max() + 2, np.nan)
    qv[qmap.index.to_numpy()] = qmap.to_numpy()
    thr = qv[np.asarray(cal)]
    with np.errstate(invalid="ignore"):
        m = valid & np.isfinite(thr) & (ret5 <= thr) & (c > o)
    pos = np.where(m)[0]
    sid = np.searchsorted(off, pos, side="right") - 1
    out = np.c_[sid.astype(np.int32), bar_local[pos].astype(np.int32), np.asarray(cal)[pos].astype(np.int32)]
    np.save(os.path.join(OUT, "sig_S3.npy"), out)
    print(f"  sig_S3: {len(out):,}  (有效截面日 {len(ok_days)})")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    t = time.time()
    print("[1/2] 清洗 + 信号(S1/S2/S4)")
    meta = build()
    print("[2/2] 横截面分位 + 信号(S3)")
    build_s3(meta)
    print("done %.1fs" % (time.time() - t))
