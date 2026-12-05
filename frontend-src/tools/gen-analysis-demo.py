#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""为「从零开始学Python编程」课程生成学情分析演示数据。

**默认只生成不入库（dry-run）**：把准备好的数据写成 JSON 预览文件，
并在终端打印摘要。确认无误后加 `--apply` 才会写入 SQLite + Redis。

数据来源（对应 app/api/endpoints/analysis.py 的 _aggregate）：
  1. 掌握度分布 / 平均掌握度 / 薄弱知识点  → Redis `user_profile:{pid}` .bkt_model.{topic}.mastery_prob
  2. 学生进度排行（完成数 / 进度率）        → SQLite `user_progress`（participant_id, topic_id, completed_at）
  3. 代码提交（提交次数 / 提交人数）        → SQLite `submissions`（participant_id, topic_id, *_code, submitted_at）
  4. 活跃度趋势（近 7 天按天计数）          → SQLite `event_logs`（participant_id, timestamp, event_type, event_data）

知识点必须属于该课程才会被计入（_course_topics 取 chapter_dict 的 sections.id）。
本课程（course_id=1）共 18 个知识点：content/ch{1..6}/s{1..3}.md。

用法：
  python tools/gen-analysis-demo.py                    # 只生成预览，不写库
  python tools/gen-analysis-demo.py --apply            # 写入 SQLite + Redis
  python tools/gen-analysis-demo.py --clean            # 按标记前缀删除本脚本造的数据
  python tools/gen-analysis-demo.py --students 60      # 自定义人数（默认 60）
"""
import argparse
import json
import os
import random
import subprocess
import sys
from datetime import date, datetime, timedelta

# ── 演示数据标记：所有由本脚本写入的行/键都带这个前缀，方便精确清理 ──
MARKER = "demo-py-"

COURSE_ID = 1
CHAPTERS = 6
SECTIONS_PER_CHAPTER = 3

# 修复随机种子：同一次生成可复现，便于对比与回归
SEED = 20260924

CN_SURNAMES = "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳"
CN_GIVEN = [
    "子墨", "雨桐", "思远", "梓涵", "浩然", "欣怡", "宇轩", "诗雨", "沐阳", "佳琪",
    "俊杰", "若曦", "天佑", "梦瑶", "文博", "晨曦", "嘉豪", "静怡", "泽宇", "可欣",
    "博文", "紫涵", "皓轩", "语嫣", "明轩", "婉如", "铭泽", "怡然", "承宇", "书瑶",
    "皓宇", "念之", "景行", "知微", "行知", "跃然", "清和", "星河", "朝雨", "白露",
]


def topics_of_course() -> list:
    """本课程全部知识点 id（与后端 _course_topics 的并集口径一致）。

    后端取 `chapter_dict 各 section.id ∪ knowledge_dict 的 keys`：
      - 18 个小节：content/ch{1..6}/s{1..3}.md
      - 6 个章节级知识点：ch1 ~ ch6
    合计 24 个。**必须用这个并集**，否则前端显示的进度率会偏低
    （后端用 topic_set 大小作分母，漏掉章节 key 会导致 18/24 而非 24/24）。
    """
    # 按「章」聚簇排布：ch1 及其 3 个小节 → ch2 及其 3 个小节 → ...
    # 这样在 build_cohort 里做「随序号递减」时，难度曲线才符合教学逻辑
    # （若把 6 个章节 key 全堆在开头，它们序号靠前会被误判成最薄弱）。
    ordered = []
    for c in range(1, CHAPTERS + 1):
        ordered.append("ch%d" % c)
        for s in range(1, SECTIONS_PER_CHAPTER + 1):
            ordered.append("content/ch%d/s%d.md" % (c, s))
    return ordered


def make_names(n: int) -> list:
    """造 n 个不重名的中文学生昵称。"""
    rnd = random.Random(SEED)
    names, seen = [], set()
    while len(names) < n:
        nm = rnd.choice(CN_SURNAMES) + rnd.choice(CN_GIVEN)
        if nm in seen:
            continue
        seen.add(nm)
        names.append(nm)
    return names


def build_cohort(n: int):
    """造一个班级：每人有自己的能力档位与学习节奏。

    分三档，让图表呈现出真实层次：
      strong   （约 25%）掌握度高、进度靠前、提交多
      average  （约 50%）中规中矩
      weak     （约 25%）掌握度低、进度落后、薄弱点集中在前几章
    """
    rnd = random.Random(SEED + 1)
    topics = topics_of_course()
    names = make_names(n)
    roster = []

    for i, name in enumerate(names):
        r = rnd.random()
        if r < 0.25:
            tier = "strong"
            base = rnd.uniform(0.82, 0.97)
            pace = rnd.uniform(0.85, 1.0)      # 完成进度比例
        elif r < 0.75:
            tier = "average"
            base = rnd.uniform(0.55, 0.8)
            pace = rnd.uniform(0.5, 0.85)
        else:
            tier = "weak"
            base = rnd.uniform(0.18, 0.45)
            pace = rnd.uniform(0.2, 0.5)

        # 掌握度：以 base 为中心，随知识点顺序递减（后面的章节更难、掌握更低，
        # 符合真实学情的「循序渐进 → 后段吃力」规律）。
        # 注意：薄弱点排序取「平均掌握度最低」，若前段章节被全员学过、后段只有
        # 部分人学过，需要用递减斜率把后段压下去，否则薄弱点会反常地落在前两章。
        mastery = {}
        done_count = max(1, int(round(len(topics) * pace)))
        for idx, t in enumerate(topics):
            if idx >= done_count:
                continue  # 没学到的不产生掌握度，贴近真实
            drift = -0.28 * (idx / max(1, len(topics) - 1))   # 首章 → 末章 累计降约 0.28
            val = min(0.99, max(0.02, base + drift + rnd.uniform(-0.06, 0.06)))
            mastery[t] = round(val, 4)

        # 完成进度：与掌握度覆盖的知识点一致，完成时间分布在过去 45 天内
        progress = []
        for idx, t in enumerate(topics[:done_count]):
            days_ago = 45 - int(45 * (idx / max(1, len(topics)))) + rnd.randint(-2, 2)
            days_ago = max(0, min(60, days_ago))
            ts = datetime.now() - timedelta(days=days_ago,
                                            hours=rnd.randint(0, 10),
                                            minutes=rnd.randint(0, 59))
            progress.append({"topic_id": t, "completed_at": ts.strftime("%Y-%m-%d %H:%M:%S")})

        # 代码提交：只在部分已学知识点上有提交，强档学生提交更多
        sub_ratio = {"strong": 0.7, "average": 0.45, "weak": 0.25}[tier]
        submissions = []
        for t in topics[:done_count]:
            if rnd.random() > sub_ratio:
                continue
            for _ in range(rnd.choice([1, 1, 2])):   # 偶有重交
                days_ago = rnd.randint(0, 50)
                ts = datetime.now() - timedelta(days=days_ago,
                                                hours=rnd.randint(0, 12),
                                                minutes=rnd.randint(0, 59))
                submissions.append({
                    "topic_id": t,
                    "html_code": "<div class=\"demo\">%s 的练习</div>" % name,
                    "css_code": ".demo { color: #333; }",
                    "js_code": "console.log('%s');" % t,
                    "submitted_at": ts.strftime("%Y-%m-%d %H:%M:%S"),
                })

        # 事件日志：近 7 天活跃度，作业越勤的人每天次数越多
        events_per_day = {"strong": (3, 9), "average": (1, 5), "weak": (0, 2)}[tier]
        events = []
        for d in range(7):
            day = date.today() - timedelta(days=6 - d)
            cnt = rnd.randint(*events_per_day)
            if tier == "weak" and rnd.random() < 0.4:
                cnt = 0  # 后进生有几天完全没来
            for _ in range(cnt):
                ts = datetime.combine(day, datetime.min.time()) + timedelta(
                    hours=rnd.randint(8, 22), minutes=rnd.randint(0, 59))
                events.append({
                    "timestamp": ts.strftime("%Y-%m-%d %H:%M:%S"),
                    "event_type": rnd.choice([
                        "page_view", "video_play", "code_run", "ai_help_request",
                        "quiz_submit", "note_save",
                    ]),
                    "event_data": {"page_url": "/pages/learning_page.html"},
                })

        roster.append({
            "name": name,
            "tier": tier,
            "mastery": mastery,
            "progress": progress,
            "submissions": submissions,
            "events": events,
        })
    return roster


def summarize(roster):
    """打印/返回摘要，供人工核对该批数据是否可信。"""
    topics = topics_of_course()
    n = len(roster)
    all_mastery = [v for p in roster for v in p["mastery"].values()]
    buckets = [0] * 5
    for v in all_mastery:
        buckets[min(int(v // 0.2), 4)] += 1
    avg = round(sum(all_mastery) / len(all_mastery), 4) if all_mastery else None

    # 知识点平均掌握度 → 薄弱 Top5
    topic_vals = {}
    for p in roster:
        for t, v in p["mastery"].items():
            topic_vals.setdefault(t, []).append(v)
    weak = sorted(((t, round(sum(v) / len(v), 4), len(v)) for t, v in topic_vals.items()),
                  key=lambda x: x[1])[:5]

    submissions = sum(len(p["submissions"]) for p in roster)
    submitters = sum(1 for p in roster if p["submissions"])
    progressed = sum(1 for p in roster if p["progress"])
    events = sum(len(p["events"]) for p in roster)
    tiers = {}
    for p in roster:
        tiers[p["tier"]] = tiers.get(p["tier"], 0) + 1

    return {
        "学生数": n,
        "档位分布": tiers,
        "知识点总数": len(topics),
        "掌握度样本数": len(all_mastery),
        "平均掌握度": avg,
        "掌握度分布": dict(zip(["0-0.2", "0.2-0.4", "0.4-0.6", "0.6-0.8", "0.8-1.0"], buckets)),
        "薄弱知识点Top5": [{"topic": t, "avgMastery": a, "studentCount": c} for t, a, c in weak],
        "有进度的学生": progressed,
        "进度记录条数": sum(len(p["progress"]) for p in roster),
        "提交人数": submitters,
        "提交条数": submissions,
        "事件条数": events,
    }


def write_preview(roster, summary, out_dir):
    """把生成结果落到 JSON 预览文件（不含敏感信息，纯演示数据）。"""
    os.makedirs(out_dir, exist_ok=True)
    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "marker": MARKER,
        "course_id": COURSE_ID,
        "course_title": "从零开始学Python编程",
        "summary": summary,
        "students": roster,
    }
    path = os.path.join(out_dir, "analysis-demo-preview.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    return path


def run_sqlite(sql):
    """在 backend 容器内执行 SQL（容器里有数据库与 sqlalchemy 环境）。"""
    cmd = ["docker", "exec", "-i", "ats-comp-backend", "python", "-c",
           "import sqlite3,sys;c=sqlite3.connect('/app/backend/app/db/database.db');"
           "c.executescript(sys.stdin.read());c.commit();print('sqlite ok')"]
    p = subprocess.run(cmd, input=sql, text=True, capture_output=True)
    if p.returncode != 0:
        print(p.stdout, p.stderr, file=sys.stderr)
        raise SystemExit("SQLite 写入失败")
    print(p.stdout.strip())


def run_redis_script(script):
    """在容器内执行一段 Redis Python 脚本。

    通过临时文件 + docker cp 传递（不要用 `python -c <脚本>`）：
    脚本本身短，但**参数长度和中文编码**在 Windows 上都不稳。
    """
    import tempfile
    script_path = os.path.join(tempfile.gettempdir(), "analysis-demo-redis-clean.py")
    with open(script_path, "w", encoding="utf-8") as f:
        f.write(
            "import os,redis\n"
            "r=redis.Redis(host=os.getenv('REDIS_HOST','redis'),"
            "port=int(os.getenv('REDIS_PORT','6379')),decode_responses=True)\n"
            + script)
    subprocess.run(["docker", "cp", script_path, "ats-comp-backend:/tmp/demo-redis-clean.py"],
                   check=True, capture_output=True)
    p = subprocess.run(["docker", "exec", "ats-comp-backend",
                        "python", "/tmp/demo-redis-clean.py"],
                       text=True, capture_output=True, encoding="utf-8")
    if p.returncode != 0:
        print(p.stdout, p.stderr, file=sys.stderr)
        raise SystemExit("Redis 操作失败")
    print((p.stdout or "").strip())


def apply_data(roster):
    """写入 SQLite（user_progress / submissions / event_logs）与 Redis（user_profile）。"""
    esc = lambda s: str(s).replace("'", "''")
    sql_parts = ["BEGIN;"]

    for p in roster:
        pid = MARKER + p["name"]
        for pr in p["progress"]:
            sql_parts.append(
                "INSERT INTO user_progress (participant_id,topic_id,completed_at) "
                "VALUES ('%s','%s','%s');" % (esc(pid), esc(pr["topic_id"]), esc(pr["completed_at"])))
        for s in p["submissions"]:
            sql_parts.append(
                "INSERT INTO submissions (participant_id,topic_id,html_code,css_code,js_code,submitted_at) "
                "VALUES ('%s','%s','%s','%s','%s','%s');" % (
                    esc(pid), esc(s["topic_id"]), esc(s["html_code"]),
                    esc(s["css_code"]), esc(s["js_code"]), esc(s["submitted_at"])))
        for e in p["events"]:
            edata = esc(json.dumps(e["event_data"], ensure_ascii=False))
            sql_parts.append(
                "INSERT INTO event_logs (participant_id,timestamp,event_type,event_data) "
                "VALUES ('%s','%s','%s','%s');" % (
                    esc(pid), esc(e["timestamp"]), esc(e["event_type"]), edata))
    sql_parts.append("COMMIT;")
    run_sqlite("\n".join(sql_parts))

    # Redis：每个学生一份 user_profile（bkt_model 填掌握度，其余字段保持与现网同构）
    #
    # 实现要点（踩过的坑）：60 人 × 24 知识点的 JSON 很大，且含中文昵称。
    # 直接拼成脚本用 `docker exec python -c/-` 传会踩两个雷：
    #   1) 作为命令行参数 → Windows `WinError 206: 文件名或扩展名太长`；
    #   2) 走 stdin 传中文 → 受控制台代码页影响，可能编码错乱导致写入失败。
    # 因此改为：本地写 JSON 文件 → `docker cp` 进容器 → 容器内固定脚本读取该文件。
    blobs = {}
    for p in roster:
        pid = MARKER + p["name"]
        bkt = {t: {"mastery_prob": v, "attempts": 3, "correct": int(v * 3)}
               for t, v in p["mastery"].items()}
        blobs[pid] = {
            "is_new_user": False,
            "bkt_model": bkt,
            "emotion_state": {"frustration_level": 0.05, "confidence_level": 0.6,
                              "engagement_level": 0.7},
            "behavior_patterns": {"persistence_score": 0.6, "learning_velocity": 0.5},
        }
    run_redis_via_file(blobs, pids=[MARKER + p["name"] for p in roster])


def run_redis_via_file(blobs, pids):
    """把 blobs 落到容器内文件，再用容器里固定的脚本写入 Redis。

    pids 用于清理模式：只删这批次对应的 key（这里写入模式不需要，保留签名统一）。
    """
    import tempfile
    local = os.path.join(tempfile.gettempdir(), "analysis-demo-blobs.json")
    with open(local, "w", encoding="utf-8") as f:
        json.dump(blobs, f, ensure_ascii=False)

    subprocess.run(["docker", "cp", local, "ats-comp-backend:/tmp/demo-blobs.json"],
                   check=True, capture_output=True)

    script = (
        "import os,json,redis\n"
        "r=redis.Redis(host=os.getenv('REDIS_HOST','redis'),"
        "port=int(os.getenv('REDIS_PORT','6379')),decode_responses=True)\n"
        "blobs=json.load(open('/tmp/demo-blobs.json',encoding='utf-8'))\n"
        "for k,v in blobs.items():\n"
        "    r.json().set('user_profile:'+k,'$',v)\n"
        "print('redis ok:',len(blobs),'profiles')\n"
    )
    script_path = os.path.join(tempfile.gettempdir(), "analysis-demo-redis.py")
    with open(script_path, "w", encoding="utf-8") as f:
        f.write(script)
    subprocess.run(["docker", "cp", script_path, "ats-comp-backend:/tmp/demo-redis.py"],
                   check=True, capture_output=True)

    p = subprocess.run(["docker", "exec", "ats-comp-backend",
                        "python", "/tmp/demo-redis.py"],
                       text=True, capture_output=True, encoding="utf-8")
    if p.returncode != 0:
        print(p.stdout, p.stderr, file=sys.stderr)
        raise SystemExit("Redis 写入失败")
    print((p.stdout or "").strip())


def clean_data():
    """按标记前缀删除本脚本造的数据（SQLite + Redis）。"""
    run_sqlite(
        "DELETE FROM user_progress WHERE participant_id LIKE '%s%%';\n"
        "DELETE FROM submissions  WHERE participant_id LIKE '%s%%';\n"
        "DELETE FROM event_logs   WHERE participant_id LIKE '%s%%';" % (MARKER, MARKER, MARKER))
    run_redis_script(
        "ks=list(r.scan_iter('user_profile:%s*'))\n" % MARKER
        + "for k in ks: r.delete(k)\n"
          "print('redis deleted:',len(ks))\n"
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="真正写入 SQLite + Redis（默认只预览）")
    ap.add_argument("--clean", action="store_true", help="删除本脚本造的数据")
    ap.add_argument("--students", type=int, default=60, help="学生人数（默认 60）")
    args = ap.parse_args()

    if args.clean:
        clean_data()
        print("已按前缀 %s* 清理完毕。" % MARKER)
        return

    roster = build_cohort(args.students)
    summary = summarize(roster)

    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_demo-data")
    path = write_preview(roster, summary, os.path.abspath(out_dir))

    print("=" * 62)
    print(" 学情分析演示数据 · 预览")
    print("=" * 62)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print("-" * 62)
    print("预览文件：", path)
    if args.apply:
        print("-" * 62)
        print("正在写入 SQLite + Redis ...")
        apply_data(roster)
        print("写入完成。撤销请执行：python tools/gen-analysis-demo.py --clean")
    else:
        print("当前为 dry-run，未写入任何数据。确认无误后加 --apply。")


if __name__ == "__main__":
    main()
