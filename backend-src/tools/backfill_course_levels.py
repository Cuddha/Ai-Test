# -*- coding: utf-8 -*-
"""回填教师端生成课程的讲解内容与 topic 结构。

背景：publish 早期把 knowledge_dict[*].levels 写成空数组，导致学生端四张讲解卡
永远空白；同时 knowledge_dict 是按「章」编号的，学生端按 topic_id 取不到内容。
这个脚本把存量课程改写成学生端认识的形状：

  - knowledge_dict 键改为 {course_code}_{模块}_{小节}，每节带上 levels（四张卡）；
  - levels 四级回退：原 levels → 该章的 slides 场景 → 小节正文切分 → 占位说明；
  - chapter_dict.sections[].id 改为 topic id，bodyPath 保留；
  - courses.meta 补结构快照（structureVersion / topicCount / firstTopicId / topicIds）。

脚本可重复执行：已经迁移过的课程再跑一次结果不变。

在 backend 容器内运行：
    docker exec ats-comp-backend python /app/backend/tools/backfill_course_levels.py
只预览不写库：
    docker exec ats-comp-backend python /app/backend/tools/backfill_course_levels.py --dry-run
"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for candidate in ("/app/backend", str(ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from app.crud.crud_course import course as crud_course          # noqa: E402
from app.crud.crud_course import course_content as crud_content  # noqa: E402
from app.db.database import SessionLocal                        # noqa: E402
from app.models.course_generation import (                      # noqa: E402
    CourseGenerationJob,
    CourseGenerationWorkspaceFile,
)
from app.services.course_content_resolver import (              # noqa: E402
    PENDING_LEVEL_TEXT,
    build_levels,
    extract_quiz_from_scenes,
    normalize_test_payload,
)
from app.services.course_generation.structure import make_topic_id  # noqa: E402


def workspace_bodies(db, row) -> dict:
    """该课程生成时的工作区文件 {路径: 正文}，用于取小节 markdown。"""
    meta = row.meta if isinstance(row.meta, dict) else {}
    job = None
    if row.course_code.startswith("GEN-"):
        job = db.query(CourseGenerationJob).filter(
            CourseGenerationJob.job_uid == row.course_code[4:]).first()
    if job is None and meta.get("jobUid"):
        job = db.query(CourseGenerationJob).filter(
            CourseGenerationJob.job_uid == str(meta["jobUid"])).first()
    if job is None:
        job = db.query(CourseGenerationJob).filter(
            CourseGenerationJob.published_course_id == row.id).first()
    if job is None:
        return {}
    rows = db.query(CourseGenerationWorkspaceFile).filter(
        CourseGenerationWorkspaceFile.job_id == job.id).all()
    return {item.path: item.content for item in rows}


def migrate_course(db, row, dry_run: bool = False) -> dict:
    content = crud_content.get_by_course_id(db, row.id)
    if content is None:
        return {"skipped": "没有 course_content"}

    chapter_dict = content.chapter_dict if isinstance(content.chapter_dict, dict) else {}
    old_knowledge = content.knowledge_dict if isinstance(content.knowledge_dict, dict) else {}
    if not chapter_dict:
        return {"skipped": "chapter_dict 为空"}

    files = workspace_bodies(db, row)
    scenes = None
    if isinstance(content.scenes, dict):
        scenes = content.scenes.get("scenes")

    new_knowledge = {}
    new_chapters = {}
    pending_topics = []
    test_topics = 0
    quiz_topics = 0

    for module_order, (chapter_key, chapter) in enumerate(chapter_dict.items(), start=1):
        if not isinstance(chapter, dict):
            continue
        module_title = str(chapter.get("title") or chapter_key)
        sections = chapter.get("sections") or []
        if isinstance(sections, dict):
            sections = list(sections.values())

        new_sections = []
        for section_order, section in enumerate(sections, start=1):
            section = section if isinstance(section, dict) else {}
            existing_id = str(section.get("topicId") or section.get("id") or "")
            if existing_id.startswith(f"{row.course_code}_"):
                topic_id = existing_id
            else:
                topic_id = make_topic_id(row.course_code, module_order, section_order)

            section_title = str(section.get("title") or f"第{section_order}节")
            body_path = str(section.get("bodyPath") or existing_id or "")
            body_md = files.get(body_path) or files.get(existing_id) or ""

            old_entry = old_knowledge.get(topic_id) or old_knowledge.get(chapter_key) or {}
            if not isinstance(old_entry, dict):
                old_entry = {}

            levels = build_levels(
                {"levels": old_entry.get("levels"), "moduleId": chapter_key, "bodyMd": body_md},
                scenes,
            )
            if len(levels) == 1 and levels[0].description.startswith(PENDING_LEVEL_TEXT[:10]):
                pending_topics.append(topic_id)

            test_payload = normalize_test_payload(
                old_entry.get("test_content"), topic_id, section_title,
                str(chapter.get("description") or ""),
            )
            if test_payload:
                test_topics += 1
            code_payload = None
            if isinstance(scenes, list):
                for scene in scenes:
                    if isinstance(scene, dict) and scene.get("type") == "code" \
                            and str(scene.get("key") or "").startswith(f"{chapter_key}-"):
                        code_payload = scene
                        break
            quiz_payload = extract_quiz_from_scenes(scenes, chapter_key)
            if quiz_payload:
                quiz_topics += 1

            new_knowledge[topic_id] = {
                "topic_id": topic_id,
                "title": section_title,
                "moduleId": chapter_key,
                "moduleTitle": module_title,
                "moduleOrder": module_order,
                "sectionOrder": section_order,
                "order": section_order,
                "bodyPath": body_path,
                "bodyMd": body_md,
                "levels": [{"level": lv.level, "description": lv.description} for lv in levels],
                "select_element": list(old_entry.get("select_element") or []),
                "test_content": test_payload,
                "quiz_content": quiz_payload,
                "code_content": code_payload,
            }
            new_sections.append({
                "id": topic_id,
                "topicId": topic_id,
                "title": section_title,
                "bodyPath": body_path,
                "order": section_order,
            })

        new_chapters[chapter_key] = {
            "chapter_id": chapter_key,
            "title": module_title,
            "order": module_order,
            "sections": new_sections,
        }

    topics = list(new_knowledge.keys())
    meta = dict(row.meta) if isinstance(row.meta, dict) else {}
    meta.update({
        "structureVersion": 1,
        "moduleCount": len(new_chapters),
        "sectionCount": max((len(ch.get("sections") or []) for ch in new_chapters.values()), default=0),
        "topicCount": len(topics),
        "firstTopicId": topics[0] if topics else "",
        "topicIds": topics,
        "hasTests": test_topics > 0,
        "hasQuiz": quiz_topics > 0,
        "quizCount": quiz_topics,
        "testCount": test_topics,
        "backfilled": True,
    })

    if not dry_run:
        content.knowledge_dict = new_knowledge
        content.chapter_dict = new_chapters
        content.course_code = row.course_code
        row.meta = meta
        db.commit()

    return {
        "topics": len(topics),
        "modules": len(new_chapters),
        "withTests": test_topics,
        "withQuiz": quiz_topics,
        "pending": pending_topics,
        "firstTopicId": topics[0] if topics else "",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="回填课程讲解内容与 topic 结构")
    parser.add_argument("--dry-run", action="store_true", help="只打印结果，不写库")
    parser.add_argument("--code", default="", help="只处理指定课程编码")
    args = parser.parse_args()

    with SessionLocal() as db:
        rows = crud_course.list_all(db, status=None)
        if args.code:
            rows = [row for row in rows if row.course_code == args.code]
        if not rows:
            print("没有找到课程")
            return 0

        for row in rows:
            result = migrate_course(db, row, dry_run=args.dry_run)
            flag = "预览" if args.dry_run else "已写入"
            print(f"[{flag}] id={row.id} code={row.course_code} title={row.title} -> {result}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
