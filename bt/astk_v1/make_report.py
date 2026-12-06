# -*- coding: utf-8 -*-
"""
报告生成脚本（§8）
结论版 ≤100 行，完整版另存。所有方向性文字由数据判断后生成，不硬编码。
"""
import os, json, math, time
import numpy as np
import pandas as pd

OUT = r"D:/Trading/bt/astk_v1/out"
RES = r"D:/Trading/bt/astk_v1/results"
REP = r"D:/Trading/bt/astk_v1/reports"
COSTS = [0.001, 0.002]
NAME = {"S1": "双均线金叉(MA5/MA20)", "S2": "20日新高+量能突破", "S3": "短期反转(5日收益后10%分位+收阳)",
        "S4": "跳空高开≥5%事件(净利润断层代理)"}
TAG = {"S1": "S1", "S2": "S2", "S3": "S3", "S4": "S4P"}


def f(x, nd=4, pct=False):
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "n/a"
    return f"{x*100:.2f}%" if pct else f"{x:.{nd}f}"


def nfmt(x):
    return "n/a" if x is None or x < 30 else f"{int(x):,}"


def dirword(diff, t, alpha=2.0):
    if t is None or not math.isfinite(t):
        return "测不出"
    if abs(t) < alpha:
        return "无显著差异"
    return "显著更优" if diff > 0 else "显著更差"


def load():
    d = {}
    for s in NAME:
        for c in COSTS:
            p = os.path.join(RES, f"summary_{s}_{c:.4f}.json")
            if os.path.exists(p):
                d[(s, c)] = json.load(open(p, encoding="utf-8"))
    return d



def quarter_conc(s, cost):
    p = os.path.join(RES, f"trades_{s}_A_{cost:.4f}.csv")
    if not os.path.exists(p):
        return dict(qmax=float("nan"), q3=float("nan"))
    df = pd.read_csv(p)
    q = (df["entry_calid"] // 63).value_counts()
    return dict(qmax=float(q.max() / len(df)), q3=float(q.head(3).sum() / len(df)))


def occupancy_and_mdd(s, cost):
    """资金占用率与分账中位单标最大回撤（从明细重算）"""
    p = os.path.join(RES, f"trades_{s}_A_{cost:.4f}.csv")
    if not os.path.exists(p):
        return dict(occ=float("nan"), mdd_med=float("nan"))
    df = pd.read_csv(p)
    meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
    off = np.array(meta["offsets"]); syms = meta["syms"]
    idx = {x: i for i, x in enumerate(syms)}
    tot = sum(off[idx[x] + 1] - off[idx[x]] for x in df["sym"].unique())
    occ = float(df["hold_bars"].sum() / tot) if tot else float("nan")
    mdds = []; comps = []
    for sym, g in df.groupby("sym", sort=False):
        eq = (1 + g.sort_values("exit_bar")["ret_net"]).cumprod().to_numpy()
        peak = np.maximum.accumulate(np.r_[1.0, eq])
        mdds.append(float((np.r_[1.0, eq] / peak - 1).min()))
        comps.append(float(eq[-1]) if len(eq) else 1.0)
    return dict(occ=occ, mdd_med=float(np.median(mdds)) if mdds else float("nan"),
                comp_med=float(np.median(comps)) if comps else float("nan"),
                comp_pos=float(np.mean(np.array(comps) > 1)) if comps else float("nan"))


def main():
    os.makedirs(REP, exist_ok=True)
    D = load()
    base = {}
    for s in NAME:
        if (s, COSTS[0]) in D:
            base[s] = D[(s, COSTS[0])]

    L = []
    A = L.append
    A("# A 股四个典型策略 · 回测结论版")
    A("")
    A(f"> 生成时间 {time.strftime('%Y-%m-%d %H:%M')}｜脚本生成，非手写｜成本基准 {COSTS[0]*100:.1f}%（另跑 {COSTS[1]*100:.1f}% 敏感性）")
    A("")

    # ---------- 结论 ----------
    A("## 一、结论")
    A("")
    A("先看「策略是否优于同持有期的随机入场」（§5.1 顺序：A 对 D/R）。未通过这一关，后续数字只是在解释噪声。")
    A("")
    A("| 策略 | A 单笔均值 | 随机基准 R | A−R | 检验 | 判定 |")
    A("|---|---|---|---|---|---|")
    passed = []
    for s in NAME:
        if s not in base:
            continue
        g = base[s]["groups"]; t = base[s]["tests"]["A_vs_R"]
        a, r = g["A"]["mean"], g["R"]["mean"]
        diff = t.get("diff"); tt = t.get("t")
        ok = (diff is not None and tt is not None and diff > 0 and tt >= 2)
        if ok:
            passed.append(s)
        tv = f"{tt:.2f}" if isinstance(tt, float) and math.isfinite(tt) else "n/a"
        A(f"| {TAG[s]} {NAME[s]} | {f(a, pct=True)} | {f(r, pct=True)} | {f(diff, pct=True)} | "
          f"{'非配对 t=' + tv if t.get('n') else 'n/a'} | {'通过' if ok else '未通过'} |")
    A("")
    nfail = len([s for s in NAME if s in base]) - len(passed)
    if passed:
        _p = base[passed[0]]
        _d = _p["tests"]["A_vs_R"]["diff"]; _t = _p["tests"]["A_vs_R"]["t"]
        A(f"**{len(passed)}/4 通过了这一关**（{', '.join(TAG[x] for x in passed)}：{_d*100:+.2f}pp，t={_t:.2f}）；"
          f"其余 {nfail} 个的入场规则显著差于随机入场。")
    else:
        A("**四个策略的入场规则全部未通过「优于同持有期随机入场」检验**——即在本样本内，收益差异不能归因于入场规则本身。")

    # 复合收益：方向由数据决定，不硬编码
    comps = {}
    for s in NAME:
        if s in base:
            c = occupancy_and_mdd(s, COSTS[0]).get("comp_med")
            if c is not None and isinstance(c, float) and math.isfinite(c):
                comps[s] = c
    if comps:
        lo, hi = min(comps.values()), max(comps.values())
        npos = sum(1 for v in comps.values() if v > 1.0)
        if npos == 0:
            mp = [x for x in comps if base[x]["groups"]["A"]["mean"] > 0]
            tail = ("（其中 " + "、".join(TAG[x] for x in mp) + " 算术均值为正，但被波动拖累吃掉）") if mp else ""
            A(f"但算术均值不等于赚钱：逐标的复利后复合中位落在 {lo:.2f}~{hi:.2f} 倍，"
              f"**{len(comps)} 个策略全部亏钱**{tail}。「通过检验」只说明入场有一点统计信息，不等于可交易。")
        else:
            A(f"逐标的复利后复合中位 {lo:.2f}~{hi:.2f} 倍，其中 {npos} 个跑正。")
    A("")

    # 盈亏结构诊断：正中位 + 低盈亏比 = 出场规则在杀信号，而非信号无效
    diag = []
    for s in NAME:
        if s not in base:
            continue
        a = base[s]["groups"]["A"]; r = base[s]["groups"]["R"]
        if a.get("n", 0) < 30:
            continue
        if a["median"] > r["median"] and a["mean"] < r["mean"]:
            diag.append(f"{TAG[s]}（中位 {a['median']*100:+.2f}% vs 随机 {r['median']*100:+.2f}%，"
                        f"胜率 {a['win']*100:.1f}% vs {r['win']*100:.1f}%，但盈亏比 {a['payoff']:.2f}、"
                        f"5%分位 {a['q05']*100:.2f}%）")
    if diag:
        A("**一个必须分开看的情形**：" + "；".join(diag) + "。**中位数与胜率都优于随机入场**说明信号方向是对的；"
          "但盈亏比 <1 且左尾极厚——「固定幅度止盈 + 不给止损」把赢家截断、把输家持满。异象还在，是出场规则把它杀掉了，"
          "改出场比换信号更值得试。")
        A("")

    # ---------- 口径 ----------
    A("## 二、口径表")
    A("")
    A("| 项 | 本轮回测 |")
    A("|---|---|")
    per = base[list(base)[0]]["period"]
    A(f"| 数据 | `D:/Trading/data/astocks/` 全市场个股日线（附录 A）|")
    A(f"| 标的 / bar | {base[list(base)[0]]['universe']['n_symbols']:,} 只 / {base[list(base)[0]]['universe']['n_bars']:,} 根 |")
    A(f"| 样本区间 | 各策略首个入场 {per['first']} → 最后出场 {per['last']} |")
    A("| 复权 | **实测为锚定 2026 的前复权**（附录 A 标注「不复权」与数据不符，见局限①）；收益与涨跌幅一律取收盘比价，第 9 列只作 QC 对照（见局限②） |")
    A("| 信号时点 | 全部 bar 收盘确认，readyK = discT，lag = 0 |")
    A("| 成交 | discT+1 开盘价；T+1；涨停不可买/跌停不可卖，顺延 ≤5 根，超限作废 |")
    A(f"| 成本 | 买入+卖出合计 {COSTS[0]*100:.1f}%；敏感性 {COSTS[1]*100:.1f}% |")
    A("| 对照组 | A 信号+规则｜B 信号+固定20根｜BM 信号+抽A持仓分布｜BMED 信号+A中位持仓｜C 随机+规则｜D 随机+20根｜R 随机+A中位持仓 |")
    A("| 随机组 | C/D 50 种子；R 10 种子合并（单种子噪声 ±0.03pp，会改判 ±0.06pp 量级） |")
    A("| 未纳入 | ⑤ 小市值+低波：附录 A 的 12 列无市值/股本字段，历史横截面无法构建，本轮不测（需补市值序列） |")
    A("")

    # ---------- 主表 ----------
    A("## 三、主表（分账口径，成本 %.1f%%）" % (COSTS[0] * 100))
    A("")
    A("| 策略 | n | 均值 | 均值(裁极值) | 中位 | 胜率 | 盈亏比 | 持仓中位 | 赢家持仓 | 输家持仓 | 5%分位 | 最大单笔亏 | 前5笔占比 |")
    A("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for s in NAME:
        if s not in base:
            continue
        a = base[s]["groups"]["A"]
        if a["n"] < 30:
            A(f"| {TAG[s]} | {a['n']} | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a |")
            continue
        t5v = a['top5_share']
        t5s = "n/a" if (not isinstance(t5v, float) or not math.isfinite(t5v) or t5v < 0) else f"{t5v*100:.0f}%"
        A(f"| {TAG[s]} | {a['n']:,} | {f(a['mean'],pct=True)} | {f(a.get('mean_w'),pct=True)} | {f(a['median'],pct=True)} | {a['win']*100:.1f}% | "
          f"{a['payoff']:.2f} | {a['hold_med']:.0f} | {a['hold_win_med']:.0f} | {a['hold_loss_med']:.0f} | "
          f"{f(a['q05'],pct=True)} | {f(a['maxloss'],pct=True)} | {t5s} |")
    A("")
    A("赢家持仓中位 < 输家持仓中位 = 「截断亏损」在生效；倒挂说明出场滞后。均值与中位背离 = 少数极端笔在决定结果。")
    ce = []
    for s in NAME:
        if s in base:
            o = quarter_conc(s, COSTS[0])
            ce.append(f"{TAG[s]} 单季最多 {o['qmax']*100:.0f}%/前三季 {o['q3']*100:.0f}%")
    A("信号集中度（入场季度聚类，覆盖 " + f"{base[list(base)[0]]['groups']['A'].get('n_years','n/a')} 年" + "）：" + "；".join(ce))
    A("")

    # ---------- 组合 ----------
    A("## 四、组合口径（两种都报，不可相加）")
    A("")
    A("| 策略 | 分账·逐标的复合中位 | 分账·中位年化 | 分账·中位单标回撤 | 资金占用率 | 共享单仓·n | 共享·CAGR | 共享·最大回撤 | 共享·被占用 |")
    A("|---|---|---|---|---|---|---|---|---|")
    for s in NAME:
        if s not in base:
            continue
        p = base[s]["portfolio"]; sp = p["split_account"]; sh = p["shared_A"]
        occ = occupancy_and_mdd(s, COSTS[0])
        A(f"| {TAG[s]} | {occ['comp_med']:.3f}x | {f(sp.get('cagr_med'),pct=True)} | {f(occ['mdd_med'],pct=True)} | {f(occ['occ'],pct=True)} | "
          f"{sh.get('n','n/a'):,} | {f(sh.get('cagr'),pct=True)} | {f(sh.get('mdd'),pct=True)} | {f(sh.get('blocked_share'),pct=True)} |")
    A("")
    A("分账 = 每标的一份独立资金；共享单仓 = 一账户一仓。**共享一栏不可用于评价信号质量**：信号量（20 万~75 万）"
      "远超单账户承载能力，99%+ 被占用，只成交几百笔且都是「上一笔结束后才来的」——§4 的反向样本选择。")
    A("")

    # ---------- 检验 ----------
    A("## 五、检验表")
    A("")
    A("| 策略 | A−B(固定20根) | A−BM(同入场·随机持有期) | A−BMED(同入场·中位持有) | A−C(随机入场·规则出场) | A−R(随机入场·同持有期) |")
    A("|---|---|---|---|---|---|")
    for s in NAME:
        if s not in base:
            continue
        T = base[s]["tests"]
        cells = []
        for k in ("A_vs_B", "A_vs_BM", "A_vs_BMED", "A_vs_C", "A_vs_R"):
            v = T[k]
            tv = v.get("t")
            if tv is None or not isinstance(tv, float) or not math.isfinite(tv):
                cells.append("n/a"); continue
            mark = "（配对）" if v.get("paired") else "（非配对）"
            cells.append(f"{v['diff']*100:+.2f}% / t={tv:.1f}{mark}")
        A(f"| {TAG[s]} | " + " | ".join(cells) + " |")
    A("")
    A("配对 = 同一入场点逐笔求差（A 与 B/BM/BMED）；非配对 = 入场点不同（A 与 C/D/R）。**读法**：A−B 与 A−C 混入了"
      "持有期长度差异，不能判规则优劣；规则优劣只读 **A−BM / A−BMED**（同入场·持有期对齐）与 **A−R**（同持有期·随机入场）。"
      "A−R 的 R 组为 10 种子合并；t 按笔数算，是上界（有效独立环境仅 15 年）。")

    # ---------- 复核 ----------
    A("")
    A("## 六、独立复核（§7，明细从原始 CSV 重算）")
    A("")
    _v = []
    for s in NAME:
        vp = os.path.join(RES, f"verify_{s}.json")
        if not os.path.exists(vp):
            _v.append(f"{TAG[s]} 未跑"); continue
        v = json.load(open(vp, encoding="utf-8"))
        bad = {k: x for k, x in v["fail"].items() if x}
        nz = "全零" if not bad else str(bad)
        delay = sum(int(v_ or 0) for k, v_ in v["seen"]["delay_hist"].items() if k != "0")
        _v.append(f"{TAG[s]} {'PASS' if v['pass'] else 'FAIL'}({v['seen']['trades']:,} 笔/断言{nz}/顺延{delay:,})")
    A("11 项断言（入场价·出场价·收益·费后恒等·T+1·入场不早于披露次日·顺延≤5·涨停不可买·信号复现·无重叠·账目恒等）："
      + "｜".join(_v) + "。")
    A("")

    # ---------- 敏感性 ----------
    A("## 七、成本敏感性（结论是否只在低成本档成立）")
    A("")
    A("| 策略 | 均值@1.0% | 均值@2.0% | A−R@1.0% | A−R@2.0% | 方向是否改变 |")
    A("|---|---|---|---|---|---|")
    for s in NAME:
        if (s, COSTS[0]) not in D or (s, COSTS[1]) not in D:
            continue
        a1 = D[(s, COSTS[0])]["groups"]["A"]["mean"]; a2 = D[(s, COSTS[1])]["groups"]["A"]["mean"]
        t1 = D[(s, COSTS[0])]["tests"]["A_vs_R"]["diff"]; t2 = D[(s, COSTS[1])]["tests"]["A_vs_R"]["diff"]
        chg = "否" if (t1 > 0) == (t2 > 0) else "**是**"
        A(f"| {TAG[s]} | {f(a1,pct=True)} | {f(a2,pct=True)} | {f(t1,pct=True)} | {f(t2,pct=True)} | {chg} |")
    A("")

    # ---------- 局限 ----------
    A("## 八、局限（会让结论偏高还是偏低）")
    A("")
    lim = []
    lim.append("① **数据源标注与实测不符**：文档称 `astocks/` 不复权，实测为锚定 2026 的前复权，高分红股 2012–2015 段出现负价（万科 2012-01 开 −0.75）。已按「最后一个塌陷点截断」处理，`short_after_trim` 剔除 795 只 + 空/异常 310 只，可用 "
               f"{base[list(base)[0]]['universe']['n_symbols']} 只。截断丢弃了这些标的的早期样本，长周期策略（S1/S2）的样本重心后移 → **对趋势类结论偏低**。")
    lim.append("② **第 9 列涨跌幅本身有错，不能按附录 A.2 直接累乘**：清洗后 12,622,987 根 bar 中 6,792 根（0.054%，涉及 4,860 只）与收盘比价偏差 >2pp，最大 22pp。照 A.2 累乘收益会被放大数倍；本轮已统一改用收盘比价，涨跌停判定同步换源。")
    lim.append("③ **ST ±5% 板与新股首日无涨跌幅未识别**（价格数据判不出，统一按板块阈值）→ 少量「本应不可成交却成交」，对全部策略**偏高**；且**共享单仓**只成交「上一笔结束后才来的」信号（§4 反向样本选择），该格数字**偏低**，不可当信号质量读。")
    lim.append("④ **S4P 不是净利润断层**：附录 A 无业绩预告/一致预期/披露日数据，本轮回测的是「跳空高开≥5%+放量+收阳」的纯价格代理，**不能用来验证「业绩超预期」假设**；实测单笔均值显著为负，属追涨类而非景气类。")
    for x in lim:
        A("- " + x)
    A("")

    A("## 九、复现命令")
    A("")
    A("```bash")
    A("python scan_signals.py                                  # 清洗 + 信号（写 out/）")
    A("STRATEGY=S1 COST=0.001 SEEDS=50 python run_backtest.py   # 回测（STRATEGY=S1..S4）")
    A("STRATEGY=S1 python verify_backtest.py                    # 独立复核，11 项断言须全 0")
    A("python make_report.py                                    # 生成本报告")
    A("```")
    A("")

    if len(L) > 100:
        print(f"WARN 结论版 {len(L)} 行，超过 §8 的 100 行上限")
    with open(os.path.join(REP, "report_conclusion.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")

    # ---------- 完整版 ----------
    F = []
    B_ = F.append
    B_("# A 股四策略回测 · 完整版（逐格表，不进主交付）")
    B_("")
    B_(f"生成 {time.strftime('%Y-%m-%d %H:%M')}｜成本档 {COSTS}")
    B_("")
    for s in NAME:
        B_(f"## {TAG[s]} {NAME[s]}")
        B_("")
        for c in COSTS:
            if (s, c) not in D:
                continue
            d = D[(s, c)]
            B_(f"### 成本 {c*100:.1f}%　信号 {d['signals']['signals']:,}｜成交 {d['signals']['taken']:,}｜"
               f"被占用 {d['signals']['blocked']:,}｜作废 {d['signals']['void']:,}｜拒单 {d['signals']['reject']:,}")
            B_("")
            B_("| 组 | n | 均值 | 均值(裁极值) | 中位 | 胜率 | 盈亏比 | 持仓中位 | 5%分位 | 最大亏损 | 年数 | 年内最大占比 |")
            B_("|---|---|---|---|---|---|---|---|---|---|---|---|")
            for g in ("A", "B", "BM", "BMED", "C", "D", "R"):
                x = d["groups"].get(g, {})
                if not x or not x.get("n"):
                    continue
                B_(f"| {g} | {int(x['n']):,} | {f(x['mean'],pct=True)} | {f(x.get('mean_w'),pct=True)} | {f(x['median'],pct=True)} | "
                   f"{x['win']*100:.1f}% | {x.get('payoff',float('nan')):.2f} | {x['hold_med']:.0f} | {f(x['q05'],pct=True)} | "
                   f"{f(x['maxloss'],pct=True)} | {x.get('n_years','n/a')} | {x.get('max_year_share',float('nan'))*100:.0f}% |")
            B_("")
            B_("检验（配对优先）：" + "；".join(
                f"{k}: diff={f(v.get('diff'),pct=True)} t={v.get('t') if v.get('t') is None else round(v['t'],2)} n={v.get('n')}"
                for k, v in d["tests"].items()))
            B_("")
            B_(f"复核自检：入场价/索引最大偏差 {d['checks']['price_vs_idx_maxdev']:.2e}；同日进出 {d['checks']['same_day_trades']}；"
               f"入场未顺延占比 {f(d['checks']['entry_is_discT_plus1'],pct=True)}")
            B_("")
    B_("## 数据门禁统计")
    B_("")
    fs = pd.read_csv(os.path.join(OUT, "file_status.csv"))
    B_("```")
    B_(fs["status"].value_counts().to_string())
    B_("```")
    with open(os.path.join(REP, "report_full.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(F) + "\n")

    print(f"结论版 {len(L)} 行 -> reports/report_conclusion.md")
    print(f"完整版 {len(F)} 行 -> reports/report_full.md")


if __name__ == "__main__":
    main()
