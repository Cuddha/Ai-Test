# -*- coding: utf-8 -*-
"""回填教师端生成课程里"编程"场景的空标题。

背景：小节生成器把 block["code"] 原样展开进场景字典，而 block["code"] 自带一个
空的 title，键在后面写，于是覆盖掉了 f"{section_title} · 编程练习"。
结果是教师端「课程目录」里所有"编程"条目只有图标没有文字。

脚本把存量课程里 title 为空的 code 场景补成「小节标题 · 编程练习」：
优先用 knowledge_dict 里对应 topic 的标题，退而用同前缀的 slides 场景标题。

可重复执行：已有标题的场景不会被改动。

在 backend 容器内运行：
    docker exec ats-comp-backend python /app/backend/tools/backfill_scene_titles.py --dry-run
    docker exec ats-comp-backend python /app/backend/tools/backfill_scene_titles.py
"""
import argparse
import copy
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[1]
for candidate in ("/app/backend", str(ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from sqlalchemy.orm.attributes import flag_modified                 # noqa: E402

from app.crud.crud_course import course as crud_course              # noqa: E402
from app.crud.crud_course import course_content as crud_content    # noqa: E402
from app.db.database import SessionLocal                          # noqa: E402
from app.services.course_generation.structure import make_topic_id  # noqa: E402


def section_title_from_key(scenes: List[Dict[str, Any]], key: str,
                           knowledge: Dict[str, Any], course_code: str) -> Optional[str]:
    """ch{m}-s{s}-code → 小节标题：优先查 knowledge_dict，其次复用同前缀 slides。"""
    parts = key.split("-")
    if len(parts) >= 2 and parts[0].startswith("ch") and parts[1].startswith("s"):
        try:
            module_index = int(parts[0][2:])
            section_index = int(parts[1][1:])
            entry = knowledge.get(make_topic_id(course_code, module_index, section_index))
            if isinstance(entry, dict) and entry.get("title"):
                return str(entry["title"]).strip()
        except ValueError:
            pass

    prefix = key.rsplit("-", 1)[0]
    for scene in scenes:
        scene_key = str(scene.get("key") or "")
        if scene_key == f"{prefix}-slides" and str(scene.get("title") or "").strip():
            return str(scene["title"]).strip().split(" · ")[0]
    return None


def fix_course(db, row, dry_run: bool) -> int:
    content = crud_content.get_by_course_id(db, row.id)
    if content is None or not isinstance(content.scenes, dict):
        return 0
    # 深拷贝：直接原地改 JSON 列，SQLAlchemy 检测不到变化，不会落库
    scenes = copy.deepcopy(content.scenes.get("scenes"))
    if not isinstance(scenes, list):
        return 0

    knowledge = content.knowledge_dict if isinstance(content.knowledge_dict, dict) else {}
    changed = 0
    for scene in scenes:
        if not isinstance(scene, dict) or scene.get("type") != "code":
            continue
        if str(scene.get("title") or "").strip():
            continue
        section_title = section_title_from_key(scenes, str(scene.get("key") or ""),
                                               knowledge, row.course_code)
        fixed = f"{section_title} · 编程练习" if section_title else "编程练习"
        print(f"  课程 {row.id} {scene.get('key')}: '' → {fixed}")
        scene["title"] = fixed
        changed += 1

    if changed and not dry_run:
        content.scenes = {"scenes": scenes}
        flag_modified(content, "scenes")
        db.add(content)
        db.commit()
    return changed


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    db = SessionLocal()
    total = 0
    try:
        for row in crud_course.list_all(db, status=None):
            total += fix_course(db, row, args.dry_run)
    finally:
        db.close()

    action = "待修复" if args.dry_run else "已修复"
    print(f"{action} code 场景标题：{total} 条")


if __name__ == "__main__":
    main()
