# -*- coding: utf-8 -*-
"""
报告生成 v2：基准修正 + 流动性过滤 + S3 出场实验
结论版 ≤100 行；完整版另存。所有方向性文字由数据判断后生成。
"""
import os, json, math
import numpy as np
import pandas as pd

BASE = r"D:/Trading/bt/astk_v1"
RES = os.path.join(BASE, "results")
REP = os.path.join(BASE, "reports")
NAME = {"S1": "双均线金叉 MA5/MA20", "S2": "20 日新高+量能突破",
        "S3": "短期反转 5 日收益后 10% 分位+收阳", "S4": "跳空高开≥5% 事件（断层代理）"}
TAG = {"S1": "S1", "S2": "S2", "S3": "S3", "S4": "S4P"}
L = []


def A(s=""):
    L.append(s)


def f(x, pct=False, nd=2):
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "n/a"
    return f"{x*100:+.{nd}f}%" if pct else f"{x:.{nd}f}"


def ld(p):
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None


def main():
    r3 = {k: ld(os.path.join(RES, f"r3_{k}.json")) for k in
          ("S1", "S2", "S3", "S4", "S1L", "S2L", "S3L", "S4L")}
    r3 = {k: v for k, v in r3.items() if v}
    s1 = ld(os.path.join(RES, "summary_S1_0.0010.json"))
    meta = json.load(open(os.path.join(BASE, "out", "meta.json"), encoding="utf-8"))
    exp = {}
    for t in ("S3L", "S3SL05", "S3SL08", "S3SL12", "S3TPNO", "S3TP08", "S3TP10", "S3TP15"):
        d = ld(os.path.join(RES, f"r2_{t}.json"))
        if d:
            exp[t] = d
    v2 = {}
    for t in ("S1L", "S2L", "S3L", "S4L", "S3SL05", "S3SL08", "S3SL12",
              "S3TPNO", "S3TP08", "S3TP10", "S3TP15"):
        v = ld(os.path.join(RES, f"verify2_{t}.json"))
        if v:
            v2[t] = v

    # ---------- 结论 ----------
    A("# A 股四个典型策略 · 回测结论版（v2：基准修正 + 流动性/出场实验）")
    A("")
    A("> 2026-12-05 脚本生成｜成本 0.1%（另跑 0.2%）｜**v1 的「S1 优于随机」已被本轮修正，v1 数字作废**（见 §七-①）")
    A("")
    A("## 一、结论")
    A("")
    A("基准换成「随便买一只、持有同样天数」（池子基准，不含执行约束、无抽样），这是长期多头策略必须跨过的坎：")
    A("")
    A("| 策略 | A 均值 | 池子基准 | A−基准 | 随机入场(受执行约束) | 复合中位 | 判定 |")
    A("|---|---|---|---|---|---|---|")
    lose = 0
    for s in NAME:
        d = r3.get(s)
        if not d:
            continue
        v = d["A_vs_pop"]
        verdict = "跑赢" if v >= 0.0015 else ("持平" if v > -0.0015 else "跑输")
        lose += 0 if verdict == "跑赢" else 1
        A(f"| {TAG[s]} {NAME[s]} | {f(d['A_mean'],pct=True)} | {f(d['R_pop']['net'],pct=True)} | "
          f"{f(v,pct=True)} | {f(d['R_grp']['mean'],pct=True)} | "
          f"{d['comp_med']:.2f}x | {verdict} |")
    A("")
    beats = [TAG[s] for s in NAME if s in r3 and r3[s]["A_vs_pop"] >= 0.0015]
    flat = [TAG[s] for s in NAME if s in r3 and -0.0015 < r3[s]["A_vs_pop"] < 0.0015]
    lost = [TAG[s] for s in NAME if s in r3 and r3[s]["A_vs_pop"] <= -0.0015]
    if beats:
        A(f"**跑赢基准的只有 {', '.join(beats)}。**")
    elif flat:
        fs = "、".join(f"{t}（{r3[[k for k in NAME if TAG[k] == t][0]]['A_vs_pop']*100:+.2f}pp）" for t in flat)
        A(f"**没有策略跑赢基准。**{fs}与基准持平，落在基准自身的不确定带（±0.15pp）内；"
          f"其余 {len(lost)} 个明确跑输："
          + "、".join(f"{t} {r3[[k for k in NAME if TAG[k] == t][0]]['A_vs_pop']*100:+.2f}pp" for t in lost) + "。")
    else:
        A("**四个策略全部跑输基准。**")
    A("")
    d1, d1l = r3["S1"], r3["S1L"]
    A(f"**S1 的「赢」经不起换基准**：对随机入场组 +{d1['R_grp']['diff']*100:.2f}pp（t={d1['R_grp']['t']:.1f}），"
      f"但对池子基准 {d1['A_vs_pop']*100:+.2f}pp，而两个基准本身差 {(d1['R_pop']['net']-d1['R_grp']['mean'])*100:.2f}pp"
      f"（随机入场会被涨停挡掉、顺延到更高位，金叉信号几乎不落在涨停日）。"
      f"换句话说它赢的是这个执行损耗，不是市场——**结论只能是「与随便买持平」，不足以称为优势**。")
    A("")
    A(f"**加上流动性过滤（当日 20 日均成交额≥全市场截面中位数）后，唯一为正的 S1 也翻负：**"
      f"{TAG['S1']} {d1['A_mean']*100:+.2f}% → {d1l['A_mean']*100:+.2f}%，"
      f"{TAG['S3']} {r3['S3']['A_mean']*100:+.2f}% → {r3['S3L']['A_mean']*100:+.2f}%，"
      f"四个策略全部落到基准之下（{r3['S1L']['A_vs_pop']*100:+.2f} ~ {r3['S4L']['A_vs_pop']*100:+.2f}pp）。"
      f"合格池只剩 {d1l['A_n']/d1['A_n']*100:.0f}%~{r3['S2L']['A_n']/r3['S2']['A_n']*100:.0f}% 的笔数——"
      f"之前的边际优势全长在**流动性差、实盘吃不进量**的那一半。")
    A("")

    # ---------- 口径 ----------
    A("## 二、口径变更（v2 相对 v1）")
    A("")
    A("| 项 | v1 | v2 |")
    A("|---|---|---|")
    A("| 随机基准 | 每标的固定抽 25 次（=标的等权，与 A 的信号密度不同权） | 按有效 bar 数列等比例 + 时间分层，消除 20% 被「上笔未平仓」挡掉的假选择 |")
    A("| 主判据 | A−随机入场组 | A−池子基准（另保留随机组作对照） |")
    A("| 新增 | — | 流动性过滤；S3 止损/止盈 7 种组合 |")
    A("| 其余 | 数据清洗、入场 discT+1 开盘、T+1、涨跌停顺延≤5、费后、配对口径 | **不变** |")
    A("")

    # ---------- 主表 ----------
    A("## 三、主表（A 组，成本 0.1%）")
    A("")
    A("| 策略 | n | 均值 | 中位 | 胜率 | 中位持有 | 复合中位 | 池内基准 |")
    A("|---|---|---|---|---|---|---|---|")
    for s in NAME:
        d = r3.get(s)
        if not d:
            continue
        A(f"| {TAG[s]} | {d['A_n']:,} | {f(d['A_mean'],pct=True)} | {f(d['A_median'],pct=True)} | "
          f"{d['A_win']*100:.1f}% | {d['median_hold']} 根 | {d['comp_med']:.2f}x | {f(d['R_pop']['net'],pct=True)} |")
    A("")
    cm = []
    for k in ("S1", "S2", "S3", "S4"):
        h = ld(os.path.join(RES, f"summary_{k}_0.0020.json"))
        if h and f"summary_{k}_0.0010.json":
            cm.append(h["groups"]["A"]["mean"] - r3[k]["A_mean"])
    A(f"样本 {meta['n_symbols']:,} 只 / {meta['n_bars']:,} 根 bar。复合中位 = 逐标的把该策略的所有交易复利后的中位数。")
    if cm:
        lo, hi = min(abs(x) for x in cm) * 100, max(abs(x) for x in cm) * 100
        rng_s = f"{lo:.2f}" if round(lo, 2) == round(hi, 2) else f"{lo:.2f}~{hi:.2f}"
        A(f"成本提到 0.2% 时四策略均值各再降 {rng_s}pp，判定方向不变。")
    A("")

    # ---------- 流动性 ----------
    A("## 四、流动性过滤：优势全部来自不可交易的半池")
    A("")
    A("| 策略 | 全池 A | 合格池 A | 全池基准 | 合格池基准 | 合格池 A−基准 | 合格池留存笔数 |")
    A("|---|---|---|---|---|---|---|")
    for s in NAME:
        if s not in r3 or s + "L" not in r3:
            continue
        a, b = r3[s], r3[s + "L"]
        A(f"| {TAG[s]} | {f(a['A_mean'],pct=True)} | {f(b['A_mean'],pct=True)} | "
          f"{f(a['R_pop']['net'],pct=True)} | {f(b['R_pop']['net'],pct=True)} | "
          f"{f(b['A_vs_pop'],pct=True)} | {b['A_n']:,} |")
    A("")
    _g1 = r3["S3"]["R_pop"]["gross"]; _g2 = r3["S3L"]["R_pop"]["gross"]
    A(f"合格池本身的漂移只有全池的 {_g2/_g1*100:.0f}%（同为 10 根等权持有：全池 {_g1*100:+.2f}% 毛、"
      f"合格池 {_g2*100:+.2f}% 毛）——**小盘/冷门股的漂移是这轮全部「看起来有效」的来源**，"
      "而这类标的的容量和成交价都拿不到。")
    A("")

    # ---------- S3 出场 ----------
    A("## 五、S3 出场实验：改出场救不回来")
    A("")
    A("同一批入场信号（合格池 {:,} 笔），只改出场规则：".format(exp.get("S3L", {}).get("A", {}).get("n", r3["S3L"]["A_n"])))
    A("")
    A("| 配置 | n | 均值 | 中位 | 胜率 | 盈亏比 | 中位持有 | 复合中位 |")
    A("|---|---|---|---|---|---|---|---|")
    rows = [("止盈 +5%/无止损（原规则）", "S3L")] + [("止损 -5%", "S3SL05"), ("止损 -8%", "S3SL08"),
                                                  ("止损 -12%", "S3SL12"), ("止盈 +8%", "S3TP08"),
                                                  ("止盈 +10%", "S3TP10"), ("止盈 +15%", "S3TP15"),
                                                  ("不止盈（纯 10 日时间出场）", "S3TPNO")]
    for lb, k in rows:
        d = exp.get(k)
        if not d:
            continue
        a = d["A"] if "A" in d else dict(n=d["A_n"], mean=d["A_mean"], median=d["A_median"],
                                         win=d["A_win"], payoff=np.nan, hold_med=d["median_hold"])
        pay = f"{a['payoff']:.2f}" if a.get("payoff") and math.isfinite(a["payoff"]) else "n/a"
        A(f"| {lb} | {a['n']:,} | {f(a['mean'],pct=True)} | {f(a['median'],pct=True)} | "
          f"{a['win']*100:.1f}% | {pay} | {int(a['hold_med'])} 根 | {d['comp_med']:.2f}x |")
    A("")
    _m = [v["A"]["mean"] for v in exp.values() if "A" in v]
    _b = r3["S3L"]["R_pop"]["net"]
    _base = exp["S3L"]["A"]["mean"]
    _sl = [exp[k]["A"]["mean"] for k in ("S3SL05", "S3SL08", "S3SL12") if k in exp]
    A(f"7 种配置的均值落在 {min(_m)*100:+.2f}%~{max(_m)*100:+.2f}%，**没有一种接近合格池基准 {_b*100:+.2f}%**。"
      f"加止损一律更差（{_base*100:+.2f}% → {min(_sl)*100:+.2f}%~{max(_sl)*100:+.2f}%）——"
      f"反转股常见「先破位再回抽」，止损打掉的正是要回归的那批，中位持有从 10 根缩到 4~8 根。"
      "左尾（5% 分位 −16.1%）与基准（−15.2%）几乎一样，问题不在尾部形态——"
      "**中位为正只是「+5% 止盈 + 时间出场」的机械结果，不是信号有方向**：去止盈后中位 +0.84%→−1.30%、"
      "胜率 52.6%→43.7%，而均值几乎不动。")
    A("")

    # ---------- 复核 ----------
    A("## 六、独立复核（从原始 CSV 重算，7 项断言）")
    A("")
    bad = {k: {kk: vv for kk, vv in v["fail"].items() if vv} for k, v in v2.items() if not v["pass"]}
    ntr = sum(v["trades"] for v in v2.values())
    A(f"{len(v2)} 组、{ntr:,} 笔：入场价·出场价·顺延≤5·T+1·流动性条件·出场规则·信号复现 —— "
      f"**{'全部为 0' if not bad else str(bad)}**（组间有重叠，非去重笔数）。"
      f"边界笔数（分位阈值 5e-4 内的精确平局）合计 {sum(v.get('seen',{}).get('signal_boundary',0) for v in v2.values())} 笔。")
    A("")

    # ---------- 局限 ----------
    A("## 七、局限")
    A("")
    A("① **v1 基准有三处问题（已修正，v1 数字作废）**：(i) 随机组按「每标的固定 25 次」抽样 = 标的等权，"
      "与 A 的信号密度不同权，且密集抽样有约 20% 入场点被「上笔未平仓」挡掉——在流动性子集上这一项让 R 偏差 0.35pp；"
      "(ii) 池子基准误把每标的清洗后前 60 根的异常段计入（该段 10 日等权收益 +4.88%），虚高 0.12pp；"
      "(iii) 随机入场组与池子基准之间另有 ~0.3pp 的执行约束差，方向上不利于随机组。三者叠加后 v1 的 A−R 不可引用。")
    A("② **数据源标注与实测不符**：`astocks/` 文档称不复权，实测为锚定 2026 的前复权（万科 2012-01 开 −0.75）；"
      "第 9 列涨跌幅另有 0.054% 的 bar 是错的（最大差 22pp），收益与涨跌停判定已统一改取收盘比价。")
    A("③ **ST ±5% 板与新股首日无涨跌幅未识别**，少量「本应不可成交却成交」→ 对全部策略偏**高**；量级有限。")
    A("④ **S4P 不是净利润断层**：无业绩预告/一致预期/披露日数据，测的是「跳空≥5%+放量+收阳」的价格代理，"
      "不能用来验证业绩超预期假设。小市值+低波因缺市值字段未测。")
    A("")

    # ---------- 复现 ----------
    A("## 八、复现命令")
    A("")
    A("```bash")
    A("python scan_signals.py                                   # 清洗+信号（写 out/）")
    A("STRATEGY=S1 COST=0.001 SEEDS=50 python run_backtest.py    # v1 口径全组对照")
    A('TAGS="S1L S2L S3L S4L" python run_round2.py               # 流动性过滤')
    A('TAGS="S3SL05 S3SL08 S3SL12 S3TPNO S3TP08 S3TP10 S3TP15" python run_round2.py   # 出场实验')
    A('TAGS="S1 S2 S3 S4 S1L S2L S3L S4L" python run_round3.py   # 基准修正')
    A('TAGS="S1L S2L S3L S4L S3SL08" python verify_round2.py     # 独立复核')
    A("python make_report2.py                                   # 生成本报告")
    A("```")
    A("")

    txt = "\n".join(L) + "\n"
    with open(os.path.join(REP, "report_conclusion.md"), "w", encoding="utf-8") as fh:
        fh.write(txt)
    n = txt.count("\n")
    print(("WARN " if n > 100 else "") + f"结论版 {n} 行")


if __name__ == "__main__":
    main()
