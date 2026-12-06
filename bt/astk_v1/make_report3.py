# -*- coding: utf-8 -*-
"""生成 Level 0 情绪回测的结论版报告（≤100 行）。"""
import os, json, math
import numpy as np
import pandas as pd
import run_sentiment as rs

OUT, RES, REP = rs.OUT, rs.RES, os.path.join(rs.BASE, "reports")
L = []


def A(s=""):
    L.append(s)


def f(x, pct=False, dig=2):
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "n/a"
    return f"{x*100:+.{dig}f}%" if pct else f"{x:,.{dig}f}"


def ld(p):
    return json.load(open(os.path.join(RES, p), encoding="utf-8")) if os.path.exists(
        os.path.join(RES, p)) else None


q = ld("sent_quintile.json")
r1 = ld("sent_liq.json")
r2 = ld("sent_subperiod.json")
r3 = ld("sent_year.json")
g_pre = ld("sent_gate.json")
g_dir = ld("sent_gate_dir.json")
r4 = ld("sent_year_gate.json")
r20 = ld("sent_2020.json")
vf = ld("verify_sentiment.json")

meta = json.load(open(os.path.join(OUT, "meta.json"), encoding="utf-8"))
sd = pd.read_csv(os.path.join(OUT, "sent_daily.csv"), index_col=0)
p = sd["p_comp"].to_numpy()
valid = np.isfinite(p)
dates = meta["calendar_dates"]

# ------------------------------------------------------------------ 正文
A("# A 股市场情绪状态回测 · Level 0（结论版）")
A()
A(f"数据：本机全 A 日线（附录 A 口径），{meta['n_symbols']:,} 只 / {meta['n_bars']:,} 根 bar；"
  f"市场面板 {int((sd['n_stock'] > 0).sum()):,} 个交易日，情绪分位可用 {int(valid.sum()):,} 天"
  f"（{dates[int(np.where(valid)[0][0])]} → {dates[-1]}）。成本 {rs.COST*100:.1f}%。")
A()
A("## 一、结论")
A()
c10 = q["p_comp_H10"]["bins"]
c5 = q["p_comp_H5"]["bins"]
c20 = q["p_comp_H20"]["bins"]
A(f"1. **情绪状态确实含信息，而且方向与直觉相反**：市场越热，后续 N 日收益越高。"
  f"持有 10 日从最冷档 {f(c10[0]['mean'],True)} 升到最热档 {f(c10[4]['mean'],True)}，"
  f"Q5−Q1 = {(c10[4]['mean']-c10[0]['mean'])*100:+.2f}pp（NW t={q['p_comp_H10']['bins'][4]['nw_t']:.2f}，"
  f"已按 lag=9 校正重叠样本）。"
  f"**但这不是线性梯度**：Q1→Q4 几乎持平（{f(c10[0]['mean'],True)}→{f(c10[3]['mean'],True)}），"
  f"全部价差来自最热那一档。5 日档五档单调，10/20 日档 Q2/Q3 有回落，方向一致但形状不整齐。")
_g1 = r2["p_comp_H10"]["early"]["gap"]; _g2 = r2["p_comp_H10"]["late"]["gap"]
A(f"2. **但这个区分度在 2020 年后大幅衰减**：Q5−Q1 由 2013–2019 的 {_g1*100:+.2f}pp "
  f"降到 2020–2026 的 {_g2*100:+.2f}pp，只剩原来的 {_g2/_g1*100:.0f}%。")
_gp = [g_pre[k]["A_mean"] - g_pre["_base"]["A_mean"] for k in ("G1_避开最热20%", "G2_避开最热40%", "G3_只在最冷20%")]
A(f"3. **套到 S1 上，预设的「避开过热」闸门全部更差**：Δ 为 {min(_gp)*100:+.2f}pp ~ {max(_gp)*100:+.2f}pp"
  f"（无闸门 S1 均值 {f(g_pre['_base']['A_mean'],True)}，{g_pre['_base']['A_n']:,} 笔）。"
  f"原因很简单——我把方向做反了。")
h1, h2 = g_dir["H1_只在最热20%"], g_dir["H2_只在最热40%"]
A(f"4. **反向闸门（只在最热时交易）数字好看，但不成立**：H1 把 S1 均值从 "
  f"{f(g_dir['_base']['A_mean'],True)} 提到 {f(h1['A_mean'],True)}（Δ {(h1['A_mean']-g_dir['_base']['A_mean'])*100:+.2f}pp），"
  f"同闸门下随机入场也提到 {f(h1['R_mean'],True)}（ΔR {(h1['R_mean']-h1['R_base_mean'])*100:+.2f}pp）。"
  f"但这是**由数据反推的事后假设**，且 2020 后 7 年里只有 3 年为正、"
  f"剔除 2024 一年后 edge 从 {r20['hot20']['edge']*100:+.2f}pp 掉到 "
  f"{r20['hot20']['drop_big_year']['edge_if_dropped']*100:+.2f}pp。")
A("5. **判断：情绪状态在本样本内不是一个可用的择时闸门。**它确实含信息（最热档价差在流动性池里仍保留 "
  f"{r1['p_comp_H10']['keep']*100:.0f}%），但价差高度集中在早年与个别年份，稳定性和幅度都不足以承担择时成本。")
A()
A("## 二、口径")
A()
A("| 项目 | 处理 |")
A("|---|---|")
A("| 情绪变量 | ①涨停家数占比 ②涨跌家数比(log) ③成交额合计(log) ④等权指数距 60 日高点位置（取负绝对值，越近越高） |")
A("| 分位数 | **过去 500 个交易日滚动百分位**（min 250），绝不用全样本分位；四变量等权平均为 p_comp |")
A("| 状态→成交 | t 日收盘定状态 → **t+1 开盘买入 → t+1+N 开盘卖出**；与引擎成交口径一致 |")
A("| 市场收益 | 等权、开-开、只取同标的且相邻日历日的 bar（避免停牌跨越被当成单日收益） |")
A("| 涨跌停 | 按板块与日期判定（创业板 2020-08-24 前后 10%/20%），用收盘比价而非原始涨跌幅列 |")
A("| 横截面宽度 | 当日有价的全部标的，按各自清洗后的第 2 根 bar 起计（与引擎一致） |")
A()
A("## 三、Q1 情绪状态 → 后续市场收益（等权，持有 N 日）")
A()
A("| 持有 | Q1 最冷 | Q2 | Q3 | Q4 | Q5 最热 | Q5−Q1 | 全样本 |")
A("|---|---|---|---|---|---|---|---|")
for N, cc in ((5, c5), (10, c10), (20, c20)):
    A(f"| {N} 日 | {f(cc[0]['mean'],True)} | {f(cc[1]['mean'],True)} | {f(cc[2]['mean'],True)} | "
      f"{f(cc[3]['mean'],True)} | {f(cc[4]['mean'],True)} | **{(cc[4]['mean']-cc[0]['mean'])*100:+.2f}pp** | "
      f"{f(q[f'p_comp_H{N}']['all_mean'],True)} |")
A()
A("单变量（持有 10 日，Q5−Q1）：" + "；".join(
    f"{n} {(q[k+'_H10']['bins'][4]['mean']-q[k+'_H10']['bins'][0]['mean'])*100:+.2f}pp"
    for n, k in (("涨停占比", "p_lu_share"), ("涨跌家数比", "p_adr_log"),
                 ("成交额", "p_amt_log"), ("距高点位置", "p_pos60")))
  + "。**涨跌家数比几乎没有区分度**（≈0），有信息的是涨停强度、成交额水平、以及趋势位置——"
    "说明不是所有「情绪」都能用，只有能被资金和价格同时确认的那部分。")
A()
A("## 四、稳健性三检验")
A()
A(f"**R1 流动性池**（把市场收益换成只算流动性合格的一半）：p_comp 的 Q5−Q1 由 "
  f"{r1['p_comp_H10']['all']['gap']*100:+.2f}pp 降到 {r1['p_comp_H10']['liq']['gap']*100:+.2f}pp，"
  f"**保留 {r1['p_comp_H10']['keep']*100:.0f}%**。→ 不是纯粹的小盘股 beta，这一条通过。"
  f"（对照：涨停占比只保留 {r1['p_lu_share_H10']['keep']*100:.0f}%，它才是小盘驱动的那一个。）")
A()
A(f"**R2 子区间**：2013–2019 为 {r2['p_comp_H10']['early']['gap']*100:+.2f}pp，"
  f"2020–2026 仅 {r2['p_comp_H10']['late']['gap']*100:+.2f}pp。→ **效果随时间衰减，近年基本不可用**。")
A()
hy = r3["hot_by_year"]
top3 = sorted(hy.items(), key=lambda x: -x[1])[:3]
A(f"**R3 年度集中度**：最热 20% 共 {r3['hot_days']} 天、最冷 20% 共 {r3['cold_days']} 天，"
  f"分散在 {len(hy)} 个年份，但前三多年份是 "
  + "、".join(f"{int(y)} 年 {n} 天" for y, n in top3)
  + f"（合计 {sum(n for _, n in top3)} 天，占 {sum(n for _, n in top3)/r3['hot_days']*100:.0f}%）。"
  "持有 10 日重叠后，有效独立观测远少于表面天数，这也是 NW t 只能算「参考」的原因。")
A()
A("## 五、套到 S1 上的闸门实验")
A()
A("| 闸门 | 内容 | S1 笔数 | S1 均值 | Δ vs 无闸门 | 同闸门随机 | ΔR | 判定 |")
A("|---|---|---|---|---|---|---|---|")
A(f"| — | 无闸门 | {g_pre['_base']['A_n']:,} | {f(g_pre['_base']['A_mean'],True)} | — | — | — | 基准 |")
for k, name in (("G1_避开最热20%", "预设·避开最热 20%"), ("G2_避开最热40%", "预设·避开最热 40%"),
                ("G3_只在最冷20%", "预设·只在最冷 20%")):
    d = g_pre[k]
    A(f"| {name} | — | {d['A_n']:,} | {f(d['A_mean'],True)} | {f(d['A_mean']-g_pre['_base']['A_mean'],True).replace('%','pp')} | "
      f"{f(d['R_mean'],True)} | {f(d['R_mean']-d['R_base_mean'],True).replace('%','pp')} | 更差 |")
for k, name in (("H1_只在最热20%", "事后·只在最热 20%"), ("H2_只在最热40%", "事后·只在最热 40%"),
                ("H3_只在中段20-80%", "事后·只在中段 20–80%")):
    d = g_dir[k]
    ok = (d["A_mean"] - g_dir["_base"]["A_mean"]) > d["R_mean"] - d["R_base_mean"] and \
         (d["A_mean"] - g_dir["_base"]["A_mean"]) > 0.015
    A(f"| {name} | — | {d['A_n']:,} | {f(d['A_mean'],True)} | {f(d['A_mean']-g_dir['_base']['A_mean'],True).replace('%','pp')} | "
      f"{f(d['R_mean'],True)} | {f(d['R_mean']-d['R_base_mean'],True).replace('%','pp')} | {'表面有效' if ok else '无效'} |")
A()
dd = r4["delta"]
pos = [y for y in dd if dd[y] > 0]
A(f"**H1（只在最热 20%）的分年度增益**：{len(pos)}/{len(dd)} 年为正。最大两年 "
  f"{max(dd,key=dd.get)} 年 {dd[max(dd,key=dd.get)]*100:+.2f}pp、"
  f"{sorted(dd,key=dd.get)[-2]} 年 {dd[sorted(dd,key=dd.get)[-2]]*100:+.2f}pp；"
  f"最差 {min(dd,key=dd.get)} 年 {dd[min(dd,key=dd.get)]*100:+.2f}pp。"
  "**符号在年份之间反复翻转**，这是「跟随当年行情」的特征，不是稳定规律。")
A()
b20 = r20["hot20"]["by_year"]
A(f"**只看 2020 年后**：无闸门 edge（S1−随机）{r20['base']['edge']*100:+.2f}pp；"
  f"只在最热 20% 时 {r20['hot20']['edge']*100:+.2f}pp，看似改善，但逐年为 "
  + "、".join(f"{y} {(b20[y]['a']-b20[y]['r'])*100:+.2f}pp" for y in sorted(b20))
  + f"，正号 {len(r20['hot20']['pos_years'])}/{r20['hot20']['n_years']} 年；"
  f"**剔除增益最大的 {r20['hot20']['drop_big_year']['year']} 年后 edge 只剩 "
  f"{r20['hot20']['drop_big_year']['edge_if_dropped']*100:+.2f}pp**。"
  f"热日仅 {r20['hot20']['hot_days']} 天，按 10 日持有折算有效独立块约 "
  f"{r20['hot20']['hot_days']//10} 个，不足以支撑结论。")
A()
A("## 六、局限（4 条）")
A()
A(f"① **样本只有 1 组市场**：情绪效应本质是时序现象，2013–2026 的 A 股只提供了约 15 个独立年度、"
  f"两轮完整牛熊。任何「情绪择时」结论的统计功效都很低，本轮 NW t={q['p_comp_H10']['bins'][4]['nw_t']:.1f} 也不能当成强证据。")
A("② **情绪变量全部是价格的函数**：涨停、成交额、位置都由价格与成交量算出，"
  "所以「情绪预测收益」与「动量预测收益」在本轮不可区分。要分开必须引入价格之外的信息（两融、北向、舆情）。")
A(f"③ **前向收益用等权市场，不是可交易组合**：等权口径天然偏向小盘，虽已用流动性池做过对照"
  f"（价差保留 {r1['p_comp_H10']['keep']*100:.0f}%），但真实容量、冲击成本未计。")
A("④ **闸门只作用于入场时点，未做仓位调节**：本轮的闸门是「允许/不允许开仓」的硬开关。"
  "按情绪强度调节仓位（连续权重）可能比硬开关更合理，但会引入新的参数化与过拟合空间，本轮未做。")
A()
A("## 七、独立复核（脚本 verify_sentiment.py）")
A()
if vf:
    v = vf["fail"]
    A(f"5 项断言：日度聚合（家数/涨停/上涨占比/成交额）、前向收益逐段、滚动分位复算、PIT 检验——"
      f"**{'全部为 0' if not any(v.values()) else str({k: x for k, x in v.items() if x})}**"
      f"（{'PASS' if vf['pass_'] else 'FAIL'}）。")
    A(f"其中 **PIT 检验最关键**：把 2020 年后的数据全部抹掉重算滚动分位，"
      f"2019 年及之前 {vf['pit_compared']:,} 个分位值**逐位不变**——分位数没有偷看未来。")
else:
    A("复核未运行。")
A()
A("## 八、复现")
A()
A("```bash")
A("cd /d/Trading/bt/astk_v1")
A("python run_sentiment.py     # 日度面板 + Q1 分位档 + 预设闸门")
A("python run_sentiment2.py    # R1 流动性池 / R2 子区间 / R3 年度 / R4 分年拆解 + 事后闸门")
A("python run_sentiment3.py    # R5 2020 年后子样本 + 逐年符号一致性")
A("python verify_sentiment.py  # 独立复核（5 项断言）")
A("python make_report3.py      # 生成本报告")
A("```")

open(os.path.join(REP, "report_sentiment.md"), "w", encoding="utf-8").write("\n".join(L) + "\n")
print("written: reports/report_sentiment.md  %d 行" % (len(L) + 1))
