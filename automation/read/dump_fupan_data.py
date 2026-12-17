#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
复盘数据全量只读导出器

把每日复盘 3 个页面（fupan_lb.html / daily_review.html / all_charts.html）
及其关联的 Excel 原始数据，全部导出为「纯文本 / Markdown」，
供金融分析 AI 直接读取，彻底去掉识图环节、无需打开 Excel。

用法：
    python automation/read/dump_fupan_data.py                    # 全量 -> stdout
    python automation/read/dump_fupan_data.py -o report.md       # 全量 -> 文件
    python automation/read/dump_fupan_data.py --section market   # 只导出某节
    python automation/read/dump_fupan_data.py --days 5           # 近期序列只看最近5天

特性：
    - 全程只读，绝不修改任何源数据文件
    - 图片/交互图一律回溯到生成它的原始 Excel/CSV/内嵌 JSON
    - 数据源：ladder_analysis / market_analysis / fupan_analysis /
      fupan_stocks / limit_up_history / hot_concept_counts.csv /
      fupan_lb.html(Plotly JSON) / all_charts.html(Plotly JSON)

依赖：openpyxl, pandas（anaconda3 环境已具备）
"""

import os
import re
import sys
import json
import html
import argparse
from datetime import datetime

# ---------------------------------------------------------------- 路径配置
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
EXCEL = os.path.join(ROOT, 'excel')
IMAGES = os.path.join(ROOT, 'images')

PATHS = {
    'ladder':       os.path.join(EXCEL, 'ladder_analysis.xlsx'),
    'market':       os.path.join(EXCEL, 'market_analysis.xlsx'),
    'fupan_analysis': os.path.join(EXCEL, 'fupan_analysis.xlsx'),
    'fupan_stocks': os.path.join(EXCEL, 'fupan_stocks.xlsx'),
    'limit_hist':   os.path.join(EXCEL, 'limit_up_history.xlsx'),
    'concept_counts': os.path.join(ROOT, 'data', 'concepts_data', 'hot_concept_counts.csv'),
    'fupan_lb_html':  os.path.join(IMAGES, 'fupan_lb.html'),
    'daily_review_html': os.path.join(IMAGES, 'daily_review.html'),
    'all_charts_html': os.path.join(EXCEL, 'html_charts', 'all_charts.html'),
}

SECTIONS = ['meta', 'summary', 'ladder', 'market', 'concept', 'leader', 'sentiment']

# ---------------------------------------------------------------- 工具函数

def _md_escape(s):
    """把单元格值转成适合 Markdown 表格的纯文本（不转义竖线以外的内容）。"""
    if s is None:
        return ''
    # NaN / NaT / pandas.NA 统一当作空
    try:
        import math
        if isinstance(s, float) and math.isnan(s):
            return ''
    except Exception:
        pass
    txt = str(s)
    if txt in ('nan', 'NaT', '<NA>', 'None'):
        return ''
    try:
        if isinstance(s, float) and s == int(s):
            return str(int(s))
        if isinstance(s, float):
            return f'{s:.4g}'
    except Exception:
        pass
    return txt.replace('|', '\\|').replace('\n', ' ').replace('\r', ' ')


def _md_table(headers, rows):
    """生成 Markdown 表格字符串。"""
    headers = [_md_escape(h) for h in headers]
    if not rows:
        return '| ' + ' | '.join(headers) + ' |\n| ' + ' | '.join(['---'] * len(headers)) + ' |\n'
    lines = ['| ' + ' | '.join(headers) + ' |',
             '| ' + ' | '.join(['---'] * len(headers)) + ' |']
    for r in rows:
        lines.append('| ' + ' | '.join(_md_escape(c) for c in r) + ' |')
    return '\n'.join(lines) + '\n'


def _clean_html_tags(s):
    """去除 HTML 标签，保留纯文本；<br> 转成 ' | ' 以分隔多行内容。"""
    if s is None:
        return ''
    t = str(s)
    t = re.sub(r'<br\s*/?>', ' | ', t, flags=re.I)
    t = re.sub(r'</?(b|u|i|strong|em|span)[^>]*>', '', t, flags=re.I)
    t = re.sub(r'<[^>]+>', '', t)
    t = t.replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&').replace('&nbsp;', ' ')
    t = re.sub(r'\s*\|\s*(\|\s*)+', ' | ', t).strip(' |')
    return t


def _hk(x):
    """安全读取 dict/list。"""
    return x if x is not None else []


# ---------------------------------------------------------------- Plotly JSON 提取

def _extract_newplot_args(script_text, marker='Plotly.newPlot'):
    """从 JS 里提取 Plotly.newPlot 的 (traces, layout, config) 参数文本。"""
    idx = script_text.find(marker)
    if idx < 0:
        return None
    start = script_text.find('(', idx)
    depth = 0
    in_str = False
    esc = False
    end = None
    for i in range(start, len(script_text)):
        c = script_text[i]
        if in_str:
            if esc:
                esc = False
            elif c == '\\':
                esc = True
            elif c == '"':
                in_str = False
        else:
            if c == '"':
                in_str = True
            elif c == '(':
                depth += 1
            elif c == ')':
                depth -= 1
                if depth == 0:
                    end = i
                    break
    if end is None:
        return None
    args_txt = script_text[start + 1:end]

    def split_top(t):
        parts = []
        d = 0
        instr = False
        e = False
        last = 0
        for i, c in enumerate(t):
            if instr:
                if e:
                    e = False
                elif c == '\\':
                    e = True
                elif c == '"':
                    instr = False
            else:
                if c == '"':
                    instr = True
                elif c in '[{(':
                    d += 1
                elif c in ']})':
                    d -= 1
                elif c == ',' and d == 0:
                    parts.append(t[last:i])
                    last = i + 1
        parts.append(t[last:])
        return parts

    return split_top(args_txt)


def _extract_json_array_after(txt, var_regex, tail_marker=None):
    """按正则定位 `var = [`，然后括号平衡提取整个 JSON 数组。"""
    m = re.search(var_regex, txt)
    if not m:
        return None
    b = txt.find('[', m.start())
    if b < 0:
        return None
    d = 0
    in_str = False
    esc = False
    end = None
    for i in range(b, len(txt)):
        c = txt[i]
        if in_str:
            if esc:
                esc = False
            elif c == '\\':
                esc = True
            elif c == '"':
                in_str = False
        else:
            if c == '"':
                in_str = True
            elif c == '[':
                d += 1
            elif c == ']':
                d -= 1
                if d == 0:
                    end = i + 1
                    break
    if end is None:
        return None
    try:
        return json.loads(txt[b:end])
    except Exception:
        return None


# ---------------------------------------------------------------- Section: meta

def section_meta(buf, latest_trade_date):
    buf.append('# A股每日复盘数据（全量只读导出）\n')
    buf.append(f'- 生成时间：{datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    buf.append(f'- 数据根目录：`{ROOT}`')
    buf.append(f'- 最新交易日：**{latest_trade_date}**')
    buf.append('- 说明：本文件由 `automation/read/dump_fupan_data.py` 生成，所有图片/交互图均已回溯为原始表格数据。\n')
    buf.append('## 目录\n')
    buf.append('0. 当日核心摘要（先看这里）\n')
    buf.append('1. 涨停梯队（天梯 Excel）\n')
    buf.append('2. 市场全景统计（market_analysis，含 5 张 PNG 原始数据）\n')
    buf.append('3. 热门概念（词云 + 轮动原始数据）\n')
    buf.append('4. 龙头入选 / 默默上涨个股走势（all_charts 原始数据）\n')
    buf.append('5. 连板/情绪 60 日走势（fupan_lb 原始数据）\n')
    buf.append('6. 晋级率统计（limit_up_history）\n')


# ---------------------------------------------------------------- Section: summary

def section_summary(buf):
    """当日核心摘要：把分散在各源的最新交易日关键指标聚合成一屏可读。"""
    import pandas as pd
    import openpyxl
    buf.append('\n---\n\n## 0. 当日核心摘要（先看这里）\n')
    buf.append('> 由脚本聚合最新交易日的关键指标。详细数据见后续各节。\n')

    # 0.1 市场情绪（market_analysis 最新行）
    try:
        df = pd.read_excel(PATHS['market'], dtype={'日期': str}).sort_values('日期')
        last = df.iloc[-1]
        keys = ['日期', '上涨家数', '下跌家数', '涨停数', '跌停数', '连板数', '炸板数',
                '涨幅超过9%家数', '跌幅超过9%家数']
        buf.append('\n### 0.1 市场情绪（最新交易日）\n')
        rows = [[k, _md_escape(last[k])] for k in keys if k in df.columns]
        buf.append(_md_table(['指标', '数值'], rows))
        # 涨停/连板次日收益
        rk = [c for c in df.columns if ('次日收入收盘涨比' in c)]
        if rk:
            rows2 = [[c.replace('次日收入收盘涨比', ''), _md_escape(last[c])] for c in rk]
            buf.append('\n涨停/连板/炸板等「次日收盘平均涨幅」：\n')
            buf.append(_md_table(['类别', '次日收盘涨比'], rows2))
    except Exception as e:
        buf.append(f'- 市场情绪读取失败：{e}\n')

    # 0.2 连板高度（fupan_lb 各 trace 最新值）
    if os.path.exists(PATHS['fupan_lb_html']):
        s = open(PATHS['fupan_lb_html'], encoding='utf-8').read()
        scripts = re.findall(r'<script[^>]*>(.*?)</script>', s, re.S)
        traces = None
        for sc in scripts:
            if 'Plotly.newPlot' not in sc:
                continue
            args = _extract_newplot_args(sc)
            if args and len(args) >= 2:
                try:
                    traces = json.loads(args[1])
                    break
                except Exception:
                    pass
        if traces:
            buf.append('\n### 0.2 连板/情绪高度（最新有效数据）\n')
            rows = []
            for t in traces:
                xs = _hk(t.get('x'))
                ys = _hk(t.get('y'))
                txt = _hk(t.get('text'))
                if not xs:
                    continue
                # 取最近一个 y 非空的数据点
                idx = len(ys) - 1
                while idx >= 0 and (ys[idx] is None or ys[idx] == ''):
                    idx -= 1
                if idx < 0:
                    continue
                label = _clean_html_tags(txt[idx]) if idx < len(txt) else ''
                rows.append([t.get('name', ''), xs[idx],
                             _md_escape(ys[idx]), label[:160]])
            buf.append(_md_table(['指标', '数据日期', '数值', '代表个股'], rows))

    # 0.3 当日最高板梯队个股（ladder 最新日期列）
    try:
        wb = openpyxl.load_workbook(PATHS['ladder'], read_only=True, data_only=True)
        ws = wb['涨停梯队']
        rows_all = list(ws.iter_rows(values_only=True))
        hdr = rows_all[0]
        date_cols = [i for i, h in enumerate(hdr) if isinstance(h, str) and '星期' in h]
        latest_col = date_cols[-1]
        latest_date = str(hdr[latest_col]).replace('\n', ' ')
        top_rows = []
        seen = set()
        for r in rows_all[1:]:
            code = r[0] if len(r) > 0 else None
            concept = r[1] if len(r) > 1 else None
            name = r[2] if len(r) > 2 else None
            val = r[latest_col] if latest_col < len(r) else None
            if not code or not val:
                continue
            tag = str(val)
            # 筛出 高板(≥3板) 或 首板/2板标记
            if re.search(r'(\d+板|首板|地板|跌停)', tag):
                key = str(code)
                if key in seen:
                    continue
                seen.add(key)
                top_rows.append([code, name, concept, tag])
        # 按板位高度排序：数字板 > 首板
        def _board_key(row):
            m = re.search(r'(\d+)\s*板', row[3])
            return int(m.group(1)) if m else 0
        top_rows.sort(key=_board_key, reverse=True)
        buf.append(f'\n### 0.3 当日({latest_date})涨停梯队个股（板位标记，已去重按板高排序）\n')
        buf.append(f'共 {len(top_rows)} 只有板位标记的个股：\n')
        buf.append(_md_table(['代码', '名称', '题材概念', '板位/状态'], top_rows[:80]))
        wb.close()
    except Exception as e:
        buf.append(f'- 梯队读取失败：{e}\n')

    # 0.4 当日热门概念 Top
    if os.path.exists(PATHS['concept_counts']):
        try:
            cdf = pd.read_csv(PATHS['concept_counts'], dtype={'date': str})
            latest_d = sorted(cdf['date'].unique())[-1]
            top = cdf[cdf['date'] == latest_d].sort_values('count', ascending=False).head(15)
            buf.append(f'\n### 0.4 当日({latest_d})热门概念 Top15（按涨停家数）\n')
            buf.append(_md_table(['概念', '涨停家数'], top[['concept', 'count']].values.tolist()))
        except Exception:
            pass


# ---------------------------------------------------------------- Section: ladder

def section_ladder(buf, days):
    import openpyxl
    buf.append('\n---\n\n## 1. 涨停梯队（天梯 Excel：`ladder_analysis.xlsx`）\n')
    buf.append('> 这是 daily_review.html「打开天梯 Excel」按钮指向的文件。原始表格，非图片。\n')

    wb = openpyxl.load_workbook(PATHS['ladder'], read_only=True, data_only=True)
    try:
        sheet_order = [s for s in wb.sheetnames]
        buf.append(f'工作表列表：{", ".join(sheet_order)}\n')

        # 1.1 涨停梯队主表（取最后 N 个日期列 + 前 4 个标识列）
        for sname in ['涨停梯队', '涨停梯队_概念分组', '涨停梯队_概念分组_成交量']:
            if sname not in wb.sheetnames:
                continue
            ws = wb[sname]
            rows_all = list(ws.iter_rows(values_only=True))
            if not rows_all:
                continue
            hdr = rows_all[0]
            # 日期列 = 含 "\n星期" 的列 + 最后的'异动预警'
            date_cols = [i for i, h in enumerate(hdr) if isinstance(h, str) and ('星期' in h or '异动' in h)]
            show_cols = list(range(0, 4)) + date_cols[-days:]
            show_hdr = [_md_escape(hdr[i]).replace('\n', ' ') for i in show_cols]
            body = []
            for r in rows_all[1:]:
                vals = [r[i] if i < len(r) else None for i in show_cols]
                # 跳过全空行
                if all(v in (None, '') for v in vals):
                    continue
                body.append(vals)
            buf.append(f'\n### 1.x [{sname}]（{len(body)} 行 × 显示最近 {len(date_cols[-days:])} 个交易日）\n')
            buf.append(_md_table(show_hdr, body))

        # 1.2 龙头 sheet（全部，按日期）
        leader_sheets = [s for s in wb.sheetnames if s.startswith('龙头') and re.search(r'\d{4}', s)]
        buf.append(f'\n### 1.4 每日龙头入选 sheet（共 {len(leader_sheets)} 个）\n')
        for sname in leader_sheets:
            ws = wb[sname]
            rows_all = list(ws.iter_rows(values_only=True))
            if not rows_all:
                continue
            hdr = rows_all[0]
            date_cols = [i for i, h in enumerate(hdr) if isinstance(h, str) and ('星期' in h or '异动' in h)]
            show_cols = list(range(0, 4)) + date_cols[-days:]
            show_hdr = [_md_escape(hdr[i]).replace('\n', ' ') for i in show_cols]
            body = []
            for r in rows_all[1:]:
                vals = [r[i] if i < len(r) else None for i in show_cols]
                if all(v in (None, '') for v in vals):
                    continue
                body.append(vals)
            buf.append(f'\n#### [{sname}]（{len(body)} 行）\n')
            buf.append(_md_table(show_hdr, body))

        # 1.3 指数数据
        if '指数数据' in wb.sheetnames:
            ws = wb['指数数据']
            rows_all = list(ws.iter_rows(values_only=True))
            if rows_all:
                hdr = rows_all[0]
                date_cols = [i for i, h in enumerate(hdr) if isinstance(h, str) and '星期' in h]
                show_cols = [0] + date_cols[-days:]
                show_hdr = [_md_escape(hdr[i]).replace('\n', ' ') for i in show_cols]
                body = []
                for r in rows_all[1:]:
                    vals = [r[i] if i < len(r) else None for i in show_cols]
                    if all(v in (None, '') for v in vals):
                        continue
                    body.append(vals)
                buf.append(f'\n### 1.5 指数数据\n')
                buf.append(_md_table(show_hdr, body))

        # 1.4 图例（热门概念 Top / 新原因）
        if '图例_涨停梯队' in wb.sheetnames:
            ws = wb['图例_涨停梯队']
            rows_all = list(ws.iter_rows(values_only=True))
            buf.append(f'\n### 1.6 图例（热门原因统计 / 新原因统计）\n')
            body = [list(r) for r in rows_all if any(v not in (None, '') for v in r)]
            buf.append(_md_table([f'c{i}' for i in range(len(body[0]))] if body else [], body))
    finally:
        wb.close()


# ---------------------------------------------------------------- Section: market

def section_market(buf, days):
    import pandas as pd
    buf.append('\n---\n\n## 2. 市场全景统计（`market_analysis.xlsx`）\n')
    buf.append('> 这是 daily_review.html 中「市场全景总览 / 市场强度 / 涨停梯队分析 / 次日涨停预期 / 开盘·炸板收益」5 张 PNG 的原始数据。\n')

    df = pd.read_excel(PATHS['market'], dtype={'日期': str})
    df = df.sort_values('日期')
    cols = list(df.columns)
    buf.append(f'- 数据规模：{len(df)} 个交易日 × {len(cols)} 个字段')
    buf.append(f'- 字段分组：市场宽度(涨跌家数) / 涨停跌停连板炸板 / 涨停·连板·开盘跌停·跌停·炸板·曾涨停 各自的次日收益统计（样本数、开/收/高/低价、实体、各类涨比）\n')

    # 2.1 市场宽度 + 核心情绪指标（最近 days 天）
    core_cols = ['日期', '上涨家数', '下跌家数', '平盘家数', '涨幅超过5%家数', '跌幅超过5%家数',
                 '涨幅超过7%家数', '跌幅超过7%家数', '涨幅超过9%家数', '跌幅超过9%家数',
                 '涨停数', '跌停数', '连板数', '炸板数']
    core_cols = [c for c in core_cols if c in cols]
    tail = df[core_cols].tail(days)
    buf.append(f'\n### 2.1 市场宽度与情绪核心指标（最近 {len(tail)} 个交易日）\n')
    buf.append(_md_table(core_cols, tail.values.tolist()))

    # 2.2 全量字段：最近 days 天（完整 117 列）
    tail_full = df.tail(days)
    buf.append(f'\n### 2.2 全部 {len(cols)} 个字段（最近 {len(tail_full)} 个交易日，完整原始值）\n')
    buf.append(_md_table(cols, tail_full.values.tolist()))

    # 2.3 最新交易日单日完整快照（键值形式，便于逐项解读）
    if len(df) > 0:
        last = df.iloc[-1]
        buf.append(f'\n### 2.3 最新交易日（{last["日期"]}）完整字段快照\n')
        buf.append('```')
        for c in cols:
            buf.append(f'{c}: {_md_escape(last[c])}')
        buf.append('```\n')


# ---------------------------------------------------------------- Section: concept

def section_concept(buf, days):
    import openpyxl
    import pandas as pd
    buf.append('\n---\n\n## 3. 热门概念（词云 + 轮动）\n')

    # 3.1 概念轮动原始计数 CSV
    buf.append('> 概念轮动图（hot_concept_rotation.png）的原始数据 = `hot_concept_counts.csv`。\n')
    if os.path.exists(PATHS['concept_counts']):
        cdf = pd.read_csv(PATHS['concept_counts'], dtype={'date': str})
        dates = sorted(cdf['date'].unique())
        recent_dates = dates[-days:]
        buf.append(f'- 覆盖日期：{dates[0]} ~ {dates[-1]}（共 {len(dates)} 天）')
        buf.append(f'- 最近 {len(recent_dates)} 天：{", ".join(recent_dates)}\n')
        sub = cdf[cdf['date'].isin(recent_dates)]
        # 按日期分组列出概念计数
        for d in recent_dates:
            day_df = sub[sub['date'] == d].sort_values('count', ascending=False)
            buf.append(f'\n#### 概念热度 {d}（共 {len(day_df)} 个概念，按涨停家数降序）\n')
            buf.append(_md_table(['概念', '涨停家数'], day_df[['concept', 'count']].values.tolist()))
    else:
        buf.append('- ⚠️ 概念轮动计数文件不存在\n')

    # 3.2 词云：用 ladder_analysis 的图例 sheet（热门原因 Top30 + 新原因）
    buf.append('\n### 3.2 概念词云原始数据（热门概念频次）\n')
    buf.append('> 词云图（hot_concept.png）由当日涨停股的「涨停原因类别」频次生成。'
               '天梯 Excel 的「图例_涨停梯队」sheet 保存了热门原因统计 Top30 与最近 5 天新原因。\n')
    wb = openpyxl.load_workbook(PATHS['ladder'], read_only=True, data_only=True)
    try:
        if '图例_涨停梯队' in wb.sheetnames:
            ws = wb['图例_涨停梯队']
            rows_all = list(ws.iter_rows(values_only=True))
            body = [list(r) for r in rows_all if any(v not in (None, '') for v in r)]
            buf.append(_md_table([f'列{i}' for i in range(max(len(r) for r in body))] if body else [], body))
    finally:
        wb.close()

    # 3.3 fupan_analysis 涨停分析 sheet：每日涨停原因明细（可选补充）
    buf.append('\n### 3.3 涨停分析明细（`fupan_analysis.xlsx` / 涨停分析 sheet）\n')
    wb = openpyxl.load_workbook(PATHS['fupan_analysis'], read_only=True, data_only=True)
    try:
        ws = wb['涨停分析']
        rows_all = list(ws.iter_rows(values_only=True))
        if rows_all:
            hdr = rows_all[0]
            date_cols = [i for i, h in enumerate(hdr) if isinstance(h, str) and '星期' in h]
            show_cols = [0] + date_cols[-days:]
            show_hdr = [_md_escape(hdr[i]).replace('\n', ' ') for i in show_cols]
            body = []
            for r in rows_all[1:]:
                vals = [r[i] if i < len(r) else None for i in show_cols]
                if all(v in (None, '') for v in vals):
                    continue
                body.append(vals)
            buf.append(f'（{len(body)} 行，显示最近 {len(date_cols[-days:])} 个交易日；首列为题材/原因，行为每日涨跌或频次）\n')
            buf.append(_md_table(show_hdr, body))
    finally:
        wb.close()


# ---------------------------------------------------------------- Section: leader

def section_leader(buf):
    buf.append('\n---\n\n## 4. 龙头入选 / 默默上涨个股走势（`all_charts.html`）\n')
    buf.append('> 这是 daily_review.html 关联的个股走势图。图内每只股票的完整信息（代码/名称/概念/30日·60日涨幅/入选日）'
               '从内嵌 Plotly JSON 提取为下表，无需看 K 线图。\n')

    if not os.path.exists(PATHS['all_charts_html']):
        buf.append('- ⚠️ all_charts.html 不存在\n')
        return

    s = open(PATHS['all_charts_html'], encoding='utf-8').read()
    frames = re.findall(r'<iframe[^>]*data-page="([^"]+)"[^>]*srcdoc="(.*?)"', s, re.S)
    label_map = {'leader': '龙头入选', 'momo': '默默上涨'}
    for name, doc in frames:
        dec = html.unescape(doc)
        cache = _extract_json_array_after(dec, r'chartData\s*=\s*\[')
        if cache is None:
            buf.append(f'- ⚠️ [{name}] 未能解析 chartData\n')
            continue
        buf.append(f'\n### 4.x {label_map.get(name, name)}（共 {len(cache)} 只）\n')
        rows = []
        for chart in cache:
            layout = chart.get('layout', {}) or {}
            title = _clean_html_tags(layout.get('title', {}).get('text', '')) if isinstance(layout.get('title'), dict) else ''
            traces = chart.get('data', []) or []
            # 提取入选/移除日
            entry_dates = []
            exit_dates = []
            for t in traces:
                lg = t.get('legendgroup') or ''
                xs = [str(x) for x in _hk(t.get('x'))]
                if lg in ('leader_entry', 'momo_entry'):
                    entry_dates.extend(xs)
                if lg == 'leader_removal':
                    exit_dates.extend(xs)
            # K线数据范围
            kline_x = []
            for t in traces:
                if t.get('type') == 'candlestick':
                    kline_x = _hk(t.get('x'))
                    break
            kline_range = f'{kline_x[0]} ~ {kline_x[-1]}' if kline_x else ''
            rows.append([title, '；'.join(entry_dates), '；'.join(exit_dates), kline_range])
        buf.append(_md_table(['股票（代码 名称 [概念] 30日/60日涨幅）', '入选日', '移除日', 'K线区间'], rows))


# ---------------------------------------------------------------- Section: sentiment

def section_sentiment(buf):
    buf.append('\n---\n\n## 5. 连板 / 情绪 60 日走势（`fupan_lb.html`）\n')
    buf.append('> 这是 fupan_lb.html 图表的原始数据，8 条曲线 × 60 个交易日。'
               '含每日最高连板、次高连板、首板数、跌停、默默上涨、隔日盈亏及对应个股名单。\n')

    if not os.path.exists(PATHS['fupan_lb_html']):
        buf.append('- ⚠️ fupan_lb.html 不存在\n')
    else:
        s = open(PATHS['fupan_lb_html'], encoding='utf-8').read()
        scripts = re.findall(r'<script[^>]*>(.*?)</script>', s, re.S)
        traces = None
        for sc in scripts:
            if 'Plotly.newPlot' not in sc:
                continue
            args = _extract_newplot_args(sc)
            if args and len(args) >= 2:
                try:
                    traces = json.loads(args[1])
                    break
                except Exception:
                    pass
        if traces is None:
            buf.append('- ⚠️ 未能解析 fupan_lb Plotly 数据\n')
        else:
            # 每个 trace 输出：日期 | 数值 | 标签(纯文本) | 备注
            for t in traces:
                name = t.get('name', '')
                xs = _hk(t.get('x'))
                ys = _hk(t.get('y'))
                texts = _hk(t.get('text'))
                customs = _hk(t.get('customdata'))
                buf.append(f'\n### 5.x [{name}]（{len(xs)} 个交易日）\n')
                rows = []
                for i in range(len(xs)):
                    label = _clean_html_tags(texts[i]) if i < len(texts) else ''
                    # customdata 常见为 [名称含标签, 代码串, 次高说明]
                    codes = ''
                    note = ''
                    cd = customs[i] if i < len(customs) else None
                    if isinstance(cd, list) and len(cd) >= 2:
                        codes = str(cd[1]).replace('\n', ' ')
                        if len(cd) >= 3:
                            note = _clean_html_tags(cd[2])
                    elif isinstance(cd, (int, float)):
                        codes = str(cd)
                    rows.append([xs[i], ys[i], label, codes, note])
                buf.append(_md_table(['日期', '数值', '个股/标签', '代码', '备注(次高几板等)'], rows))

    # 晋级率
    buf.append('\n---\n\n## 6. 晋级率统计（`limit_up_history.xlsx` / 晋级率 sheet）\n')
    buf.append('> 连板晋级率/存活率的原始统计表。\n')
    if os.path.exists(PATHS['limit_hist']):
        import pandas as pd
        df = pd.read_excel(PATHS['limit_hist'], sheet_name='晋级率', dtype={'评估日期': str})
        df = df.sort_values('评估日期')
        tail = df.tail(60)
        buf.append(f'- 共 {len(df)} 行，展示最近 {len(tail)} 行\n')
        buf.append(_md_table(list(df.columns), tail.values.tolist()))
        # 每日热门 sheet
        try:
            df2 = pd.read_excel(PATHS['limit_hist'], sheet_name='每日热门', dtype=str)
            tail2 = df2.tail(40)
            buf.append(f'\n### 每日热门（展示最近 {len(tail2)} 行，共 {len(df2)} 行）\n')
            buf.append(_md_table(list(df2.columns), tail2.values.tolist()))
        except Exception as e:
            buf.append(f'- 每日热门读取失败：{e}\n')
    else:
        buf.append('- ⚠️ limit_up_history.xlsx 不存在\n')


# ---------------------------------------------------------------- main

def build_report(days, sections):
    import openpyxl
    buf = []
    # 推断最新交易日
    latest = ''
    try:
        wb = openpyxl.load_workbook(PATHS['market'], read_only=True, data_only=True)
        ws = wb[wb.sheetnames[0]]
        for row in ws.iter_rows(min_row=ws.max_row, values_only=True):
            if row and row[0] not in (None, ''):
                latest = str(row[0])[:10]
                break
        wb.close()
    except Exception:
        pass

    builders = {
        'meta': lambda: section_meta(buf, latest),
        'summary': lambda: section_summary(buf),
        'ladder': lambda: section_ladder(buf, days),
        'market': lambda: section_market(buf, days),
        'concept': lambda: section_concept(buf, days),
        'leader': lambda: section_leader(buf),
        'sentiment': lambda: section_sentiment(buf),
    }
    order = ['meta', 'summary', 'ladder', 'market', 'concept', 'leader', 'sentiment']
    for key in order:
        if key in sections:
            builders[key]()
    return '\n'.join(buf)


def main():
    ap = argparse.ArgumentParser(description='A股复盘数据全量只读导出器')
    ap.add_argument('-o', '--output', help='输出文件路径；不指定则打印到 stdout')
    ap.add_argument('--days', type=int, default=10, help='近期序列展示的交易日/行数（默认10）')
    ap.add_argument('--section', action='append', choices=SECTIONS,
                    help='只导出指定 section，可重复；不指定则导出全部')
    args = ap.parse_args()

    sections = set(args.section) if args.section else set(SECTIONS)
    report = build_report(args.days, sections)

    if args.output:
        out = os.path.abspath(args.output)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, 'w', encoding='utf-8') as f:
            f.write(report)
        print(f'已写出：{out}（{len(report)} 字符）', file=sys.stderr)
    else:
        sys.stdout.write(report)


if __name__ == '__main__':
    main()
