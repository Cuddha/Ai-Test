"""按课程维度播种学情分析数据（可重复执行）。

背景
----
学生端上报的学习数据（user_progress / submissions / event_logs）原先没有课程维度，
而各门课程的知识点 id 又是通用的（ch1、content/ch1/s1.md …），因此教师端「学情分析」
无论选哪门课，都是在同一份数据上反复筛选，卡片数字（学生数 / 平均掌握度 / 掌握度分布 /
活跃度曲线 / 提交量）几乎一模一样。

本脚本为每门课程生成一套带 course_id 的独立学习数据：
  - user_progress / submissions / event_logs：课程自己的学生、进度、提交、行为事件
  - Redis user_profile:{pid}.bkt_model：每个学生每个知识点的掌握度（学情分析读取的快照）

学生端历史数据（course_id 为 NULL）保持原样，因此「学生端 Web 前端课程」的数字不受影响。

用法（在 backend 容器 /app/backend 下执行）
-------------------------------------------
    python -m scripts.seed_course_analytics              # 播种全部课程
    python -m scripts.seed_course_analytics 5 6          # 只播种 5、6 号课程
    python -m scripts.seed_course_analytics --reset       # 仅清空本脚本产生的课程数据
"""
from __future__ import annotations

import argparse
import random
import sys
from datetime import datetime, timedelta
from typing import Dict, Iterable, List, Optional, Sequence, Set

import pytz

from app.config.dependency_injection import get_redis_client
from app.db.database import SessionLocal
from app.models.course import Course, CourseContent
from app.models.event import EventLog
from app.models.submission import Submission
from app.models.user_progress import UserProgress

TZ = pytz.timezone("Asia/Shanghai")

# 每门课程的「班级画像」：学生数、掌握度均值/标准差、完成率、人均提交、语言
# 通过课程标题关键字匹配，匹配不到时用默认画像（学生数按课程 id 轻微浮动）
PROFILES: Dict[str, Dict[str, object]] = {
    "python": {"students": 34, "mastery_mean": 0.62, "mastery_sd": 0.17,
               "completion": 0.58, "subs": 6, "lang": "Python",
               "activity": [2, 4, 8, 5, 3, 2, 1]},
    "分布式": {"students": 22, "mastery_mean": 0.44, "mastery_sd": 0.19,
             "completion": 0.41, "subs": 4, "lang": "Go",
             "activity": [1, 9, 3, 1, 1, 6, 2]},
    "c++": {"students": 28, "mastery_mean": 0.55, "mastery_sd": 0.16,
            "completion": 0.47, "subs": 5, "lang": "C++",
            "activity": [1, 2, 6, 5, 3, 2, 1]},
    "前端": {"students": 46, "mastery_mean": 0.71, "mastery_sd": 0.13,
           "completion": 0.69, "subs": 7, "lang": "HTML/CSS/JS",
           "activity": [4, 5, 6, 7, 9, 5, 3]},
    "vue": {"students": 26, "mastery_mean": 0.66, "mastery_sd": 0.15,
            "completion": 0.61, "subs": 5, "lang": "JavaScript",
            "activity": [1, 2, 3, 4, 6, 7, 5]},
    "java": {"students": 30, "mastery_mean": 0.49, "mastery_sd": 0.18,
             "completion": 0.39, "subs": 4, "lang": "Java",
             "activity": [2, 1, 2, 3, 2, 1, 1]},
}

EVENT_TYPES: Sequence[str] = (
    "page_view", "video_play", "quiz_submit", "note_save",
    "ai_help_request", "code_run", "page_click",
)

SURNAMES = "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜"
GIVEN = ["亦航", "雨桐", "知远", "书瑶", "承宇", "思睿", "若曦", "皓轩", "静姝", "文轩",
         "梓涵", "明哲", "雅琳", "子墨", "清越", "一诺", "沐辰", "泽宇", "诗涵", "嘉树",
         "念之", "云舒", "星河", "沐阳", "婉清", "行舟", "立诚", "秋白", "砚辞", "南乔"]


def _profile_of(course: Course) -> Dict[str, object]:
    """按课程标题关键字匹配班级画像，匹配不到按 id 派生一份稳定的默认画像。"""
    title = (course.title or "").lower()
    for key, prof in PROFILES.items():
        if key in title:
            return prof
    rng = random.Random(course.id * 31 + 7)
    students = 20 + rng.randint(0, 16)
    return {"students": students, "mastery_mean": round(rng.uniform(0.45, 0.68), 2),
            "mastery_sd": 0.17, "completion": round(rng.uniform(0.4, 0.65), 2),
            "subs": rng.randint(3, 6), "lang": "通用",
            "activity": [1, 2, 3, 5, 3, 2, 1]}


def _names_for(course: Course, count: int, used: Set[str]) -> List[str]:
    """为课程生成一批不重名的中文学生姓名。"""
    rng = random.Random(1000 + course.id)
    names: List[str] = []
    tries = 0
    while len(names) < count and tries < count * 40:
        tries += 1
        name = rng.choice(SURNAMES) + rng.choice(GIVEN)
        if name in used:
            continue
        used.add(name)
        names.append(name)
    while len(names) < count:  # 极端兜底
        name = f"{course.course_code[-4:]}-{len(names) + 1:02d}"
        used.add(name)
        names.append(name)
    return names


def _clear_course(db, redis_client, course_id: int) -> None:
    """清空该课程已有的播种数据（含 Redis 档案）。"""
    pids = {pid for (pid,) in db.query(UserProgress.participant_id)
            .filter(UserProgress.course_id == course_id).distinct()}
    pids |= {pid for (pid,) in db.query(Submission.participant_id)
             .filter(Submission.course_id == course_id).distinct()}
    pids |= {pid for (pid,) in db.query(EventLog.participant_id)
             .filter(EventLog.course_id == course_id).distinct()}
    db.query(UserProgress).filter(UserProgress.course_id == course_id).delete(synchronize_session=False)
    db.query(Submission).filter(Submission.course_id == course_id).delete(synchronize_session=False)
    db.query(EventLog).filter(EventLog.course_id == course_id).delete(synchronize_session=False)
    db.commit()
    for pid in pids:
        try:
            redis_client.delete(f"user_profile:{pid}")
        except Exception:
            pass
    if pids:
        print(f"  · 清理旧数据：{len(pids)} 名学生")


def seed_course(db, redis_client, course: Course, content: Optional[CourseContent],
                used: Set[str]) -> None:
    """为一门课程播种进度 / 提交 / 行为 / BKT 掌握度。"""
    from app.api.endpoints.analysis import _course_topics

    topics = _course_topics(content) if content else []
    if not topics:
        print(f"  跳过课程 {course.id}（{course.title}）：没有知识点")
        return

    prof = _profile_of(course)
    rng = random.Random(7000 + course.id)
    _clear_course(db, redis_client, course.id)

    names = _names_for(course, int(prof["students"]), used)
    mean, sd = float(prof["mastery_mean"]), float(prof["mastery_sd"])
    completion, subs_per = float(prof["completion"]), int(prof["subs"])
    weights = list(prof["activity"])          # 旧 → 新，最后一位是今天
    now = datetime.now(TZ).replace(microsecond=0)

    # 课程内固定的「知识点难度」（不同课程的难点分布不同 → 薄弱知识点各不相同）
    diff_rng = random.Random(5000 + course.id)
    difficulty = {t: diff_rng.gauss(0, 0.07) for t in topics}

    progress_rows: List[UserProgress] = []
    sub_rows: List[Submission] = []
    event_rows: List[EventLog] = []
    profiles: Dict[str, Dict[str, object]] = {}

    for name in names:
        ability = max(0.05, min(0.95, rng.gauss(mean, 0.08)))       # 学生个人水平
        done_ratio = max(0.05, min(0.95, rng.gauss(completion, 0.18)))
        # 学习路径不是严格前缀：学生会在难点上卡住、跳过、回头补
        learned: List[str] = [
            t for t in topics
            if rng.random() < max(0.03, min(0.97, done_ratio * (1 - difficulty[t] * 3)))
        ]
        if not learned:
            learned = [topics[0]]

        for topic in learned:
            progress_rows.append(UserProgress(
                participant_id=name, topic_id=topic, course_id=course.id,
                completed_at=now - timedelta(days=rng.randint(1, 26),
                                             hours=rng.randint(0, 23)),
            ))

        # 提交：只落在已学过的知识点上
        for _ in range(max(1, int(rng.gauss(subs_per, 1.6)))):
            topic = rng.choice(learned)
            sub_rows.append(Submission(
                participant_id=name, topic_id=topic, course_id=course.id,
                html_code=f"<!-- {topic} 练习解答 -->\n<div class=\"answer\">{name}</div>",
                css_code=".answer { padding: 12px; }",
                js_code="// 练习脚本",
                submitted_at=now - timedelta(days=rng.randint(0, 12),
                                            hours=rng.randint(0, 23)),
            ))

        # 行为事件：按课程的活跃节奏铺到近 7 天
        total_events = rng.randint(9, 18)
        for _ in range(total_events):
            day_offset = rng.choices(range(7), weights=weights, k=1)[0]
            event_rows.append(EventLog(
                participant_id=name, course_id=course.id,
                event_type=rng.choice(EVENT_TYPES),
                timestamp=now - timedelta(days=6 - day_offset,
                                          hours=rng.randint(0, 12),
                                          minutes=rng.randint(0, 59)),
                event_data={"page_url": "/pages/learning_page.html",
                            "topic_id": rng.choice(topics),
                            "course_id": course.id},
            ))

        # 掌握度快照：学过的偏高、没学的偏低，再叠加课程内知识点难度
        learned_set = set(learned)
        bkt: Dict[str, Dict[str, object]] = {}
        for topic in topics:
            learned_topic = topic in learned_set
            mu = ability + (0.06 if learned_topic else -0.14) + difficulty[topic]
            value = max(0.03, min(0.97, rng.gauss(mu, sd * 0.6)))
            attempts = rng.randint(1, 6) if learned_topic else rng.randint(0, 2)
            bkt[topic] = {"mastery_prob": round(value, 4), "attempts": attempts,
                          "correct": int(round(attempts * value))}
        profiles[name] = {"participant_id": name, "is_new_user": False,
                          "bkt_model": bkt, "emotion_state": {}, "behavior_patterns": {}}

    db.add_all(progress_rows)
    db.add_all(sub_rows)
    db.add_all(event_rows)
    db.commit()

    for name, doc in profiles.items():
        try:
            redis_client.json().set(f"user_profile:{name}", "$", doc)
        except Exception as exc:  # Redis 不可用时只影响掌握度卡片
            print(f"  ! 写 Redis 失败（{name}）：{exc}")
            break

    print(f"  ✓ {course.id} {course.title}：学生 {len(names)} / 知识点 {len(topics)} / "
          f"进度 {len(progress_rows)} / 提交 {len(sub_rows)} / 事件 {len(event_rows)}")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="按课程维度播种学情分析数据")
    parser.add_argument("course_ids", nargs="*", type=int, help="只处理这些课程 id")
    parser.add_argument("--reset", action="store_true", help="只清空课程数据，不播种")
    args = parser.parse_args(argv)

    db = SessionLocal()
    redis_client = get_redis_client()
    try:
        courses = db.query(Course).order_by(Course.id).all()
        if args.course_ids:
            wanted = set(args.course_ids)
            courses = [c for c in courses if c.id in wanted]

        if args.reset:
            for course in courses:
                print(f"清空课程 {course.id} {course.title}")
                _clear_course(db, redis_client, course.id)
            return 0

        used: Set[str] = set()
        for course in courses:
            content = db.query(CourseContent).filter(
                CourseContent.course_id == course.id).first()
            seed_course(db, redis_client, course, content, used)
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
