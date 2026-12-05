#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把 gen-analysis-demo.py 产出的演示数据渲染成一个可视化预览页。

用途：在真正写库之前，让使用者直观看到「这批数据会渲染成什么样」，
确认数据可信、图表有明显看点之后，再决定是否执行 --apply。

产物：frontend-src/_demo-data/index.html（单文件，双击即可打开）

实现说明：HTML 里含 CSS 的 `{` `}` 与 `%`，因此**不能用 str.format / %-格式化**，
统一用 `@key@` 哨兵做字符串替换。
"""
import json
import os
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.abspath(os.path.join(HERE, "..", "_demo-data", "analysis-demo-preview.json"))
OUT = os.path.abspath(os.path.join(HERE, "..", "_demo-data", "index.html"))

BAR_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6"]
TIER_CN = {"strong": "优秀", "average": "中等", "weak": "后进"}
TIER_COLOR = {"strong": "#22c55e", "average": "#3b82f6", "weak": "#f97316"}


def bar_row(label, value, maxv, color, val_text=None):
    pct = (value / maxv * 100) if maxv else 0
    vt = val_text if val_text is not None else str(value)
    return (
        '<div class="row"><span class="rlabel">%s</span>'
        '<span class="rtrack"><i style="width:%.1f%%;background:%s"></i></span>'
        '<span class="rval">%s</span></div>' % (label, pct, color, vt))


def main():
    with open(DATA, encoding="utf-8") as f:
        d = json.load(f)
    s = d["summary"]
    students = d["students"]

    rank = sorted(students, key=lambda x: len(x["progress"]), reverse=True)[:20]
    day_counter = Counter(e["timestamp"][:10] for p in students for e in p["events"])
    days = sorted(day_counter)
    max_act = max((day_counter[x] for x in days), default=1)

    dist = s["掌握度分布"]
    dist_keys = ["0-0.2", "0.2-0.4", "0.4-0.6", "0.6-0.8", "0.8-1.0"]
    max_dist = max(dist.values()) if dist else 1
    weak = s["薄弱知识点Top5"]

    dist_rows = "".join(bar_row(k, dist[k], max_dist, BAR_COLORS[i])
                        for i, k in enumerate(dist_keys))
    weak_rows = "".join(bar_row(w["topic"].replace("content/", "").replace(".md", ""),
                                w["avgMastery"], 1.0, "#ef4444",
                                "%.3f" % w["avgMastery"]) for w in weak)
    act_rows = "".join(bar_row(dt[5:], day_counter[dt], max_act, "#6366f1")
                       for dt in days)

    rank_rows = "".join(
        '<tr><td class="idx">%d</td><td>%s</td>'
        '<td><span class="chip" style="background:%s">%s</span></td>'
        '<td class="num">%d / %d</td><td class="num">%.0f%%</td></tr>' % (
            i + 1, p["name"], TIER_COLOR[p["tier"]], TIER_CN[p["tier"]],
            len(p["progress"]), s["知识点总数"],
            len(p["progress"]) / s["知识点总数"] * 100)
        for i, p in enumerate(rank))

    tier_rows = "".join(
        '<div class="tier"><b style="color:%s">%s</b><span>%d 人</span></div>' % (
            TIER_COLOR[k], TIER_CN[k], v) for k, v in s["档位分布"].items())

    vals = {
        "course_title": d["course_title"],
        "course_id": str(d["course_id"]),
        "generated_at": d["generated_at"],
        "n": str(s["学生数"]),
        "avg": str(s["平均掌握度"]),
        "sub_n": str(s["提交人数"]),
        "sub_c": str(s["提交条数"]),
        "prog_c": str(s["进度记录条数"]),
        "topics": str(s["知识点总数"]),
        "ev": str(s["事件条数"]),
        "dist_rows": dist_rows,
        "weak_rows": weak_rows,
        "act_rows": act_rows,
        "tier_rows": tier_rows,
        "rank_rows": rank_rows,
        "marker": d["marker"],
    }
    html = _TEMPLATE
    for k, v in vals.items():
        html = html.replace("@" + k + "@", v)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(html)
    print("预览页已生成：", OUT)


_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>学情分析演示数据预览</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--line:#e5e7eb;--text:#1f2328;--muted:#6b7280}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);
 font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;font-size:14px}
.wrap{max-width:1120px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:20px;margin:0 0 4px}
.sub{color:var(--muted);margin-bottom:20px}
.banner{background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;
 padding:10px 14px;border-radius:8px;margin-bottom:20px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:22px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.kpi .v{font-size:24px;font-weight:650;line-height:1.2}
.kpi .k{color:var(--muted);font-size:12px;margin-top:4px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
@media(max-width:820px){.grid{grid-template-columns:1fr}}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px}
.card h2{font-size:14px;margin:0 0 14px;font-weight:650}
.row{display:flex;align-items:center;gap:10px;margin:9px 0}
.rlabel{width:96px;flex:none;color:var(--muted);font-size:12.5px;text-align:right}
.rtrack{flex:1;height:14px;background:#f0f2f5;border-radius:7px;overflow:hidden}
.rtrack i{display:block;height:100%;border-radius:7px}
.rval{width:62px;flex:none;font-variant-numeric:tabular-nums;font-size:12.5px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;color:var(--muted);font-weight:500;font-size:12px;
 padding:6px 8px;border-bottom:1px solid var(--line)}
td{padding:7px 8px;border-bottom:1px solid #f2f3f5}
td.num{text-align:right;font-variant-numeric:tabular-nums}
td.idx{color:var(--muted);width:34px}
.chip{display:inline-block;color:#fff;font-size:11px;padding:1px 8px;border-radius:20px}
.tier{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px dashed #eee}
.tier span{color:var(--muted);font-size:12.5px}
.note{color:var(--muted);font-size:12.5px;margin-top:10px;line-height:1.7}
code{background:#f3f4f6;padding:1px 5px;border-radius:4px;font-size:12px}
</style></head><body><div class="wrap">
<h1>学情分析演示数据 · 预览</h1>
<div class="sub">课程：<b>@course_title@</b>（course_id=@course_id@）　生成于 @generated_at@</div>
<div class="banner">这是 <b>dry-run 预览</b>，数据尚未写入数据库。确认无误后运行
 <code>python tools/gen-analysis-demo.py --apply</code> 才会真正写入。</div>

<div class="kpis">
<div class="kpi"><div class="v">@n@</div><div class="k">学生</div></div>
<div class="kpi"><div class="v">@avg@</div><div class="k">平均掌握度</div></div>
<div class="kpi"><div class="v">@sub_n@</div><div class="k">提交人数（共 @sub_c@ 次）</div></div>
<div class="kpi"><div class="v">@prog_c@</div><div class="k">进度记录（@topics@ 知识点）</div></div>
<div class="kpi"><div class="v">@ev@</div><div class="k">行为事件（近 7 天）</div></div>
</div>

<div class="grid">
  <div class="card"><h2>掌握度分布</h2>@dist_rows@</div>
  <div class="card"><h2>薄弱知识点 Top5</h2>@weak_rows@
    <div class="note">按知识点平均掌握度升序，越低越薄弱。</div></div>
</div>

<div class="grid">
  <div class="card"><h2>近 7 天活跃度</h2>@act_rows@</div>
  <div class="card"><h2>能力档位构成</h2>@tier_rows@
    <div class="note">用于核对生成的数据是否有层次差异，不是页面上的指标。</div></div>
</div>

<div class="card"><h2>学生进度排行（Top 20）</h2>
<table><thead><tr><th>#</th><th>学生</th><th>档位</th><th>已完成</th><th>进度</th></tr></thead>
<tbody>@rank_rows@</tbody></table></div>

<div class="note">数据标记前缀：<code>@marker@</code>　撤销：<code>python tools/gen-analysis-demo.py --clean</code></div>
</div></body></html>"""


if __name__ == "__main__":
    main()
