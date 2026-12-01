"""学生端课程目录接口（/api/v1/student/courses*）。

公开、无登录态（学生端本来就不登录），响应风格对齐 content.py：成功 code=200。

筛选规则：
  - 课程必须已经有可消费的内容：knowledge_dict 里至少有一个 topic 带真实讲解；
  - 不看 courses.status。课程生成后默认是 draft（教师端叫「停用」），
    如果按状态过滤，演示时列表永远是空的。

不下发 courseCode 以外任何教师端内部字段；courseCode 是「导入课程」用的编码。
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.crud.crud_course import course as course_repo
from app.crud.crud_course import course_content as content_repo
from app.db.database import get_db
from app.models.course import Course
from app.services.course_content_resolver import ordered_topic_ids
from app.schemas.response import StandardResponse

logger = logging.getLogger(__name__)

router = APIRouter()

# 内置的示例课程不落库（内容在 app/data/learning_content/*.json），
# 但它同样是一个可选的学习入口，所以作为固定卡片拼在目录最前面。
# 不选任何课程时学生会被模拟生成流程带到 1_1，把它列出来可以让这件事变得明确。
BUILTIN_COURSE_CARD: Dict[str, Any] = {
    "courseId": 0,
    "courseCode": "BUILTIN-FRONTEND",
    "title": "内置课程：网页前端基础",
    "description": "HTML、CSS、JavaScript 入门，6 个模块共 18 个小节，不用等生成，点开就能学。",
    "coverUrl": None,
    "moduleCount": 6,
    "sectionCount": 3,
    "topicCount": 18,
    "firstTopicId": "1_1",
    "hasTests": True,
    "updateTime": None,
    "builtin": True,
}


def _ok(data: Any, message: str = "success") -> StandardResponse:
    return StandardResponse(code=200, message=message, data=data)


def _playable_topics(content: Any) -> List[str]:
    """该课程可被学生消费的 topic（有讲解内容的那些）。"""
    knowledge = content.knowledge_dict if content is not None and isinstance(content.knowledge_dict, dict) else {}
    playable: List[str] = []
    for topic_id in ordered_topic_ids(knowledge):
        entry = knowledge.get(topic_id)
        if isinstance(entry, dict) and entry.get("levels"):
            playable.append(topic_id)
    return playable


def _card(row: Course, content: Any, playable: List[str]) -> Dict[str, Any]:
    """课程卡片：标题、简介、结构计数、第一小节。"""
    knowledge = content.knowledge_dict if isinstance(content.knowledge_dict, dict) else {}
    meta = row.meta if isinstance(row.meta, dict) else {}

    modules: Dict[str, str] = {}
    for topic_id in playable:
        entry = knowledge.get(topic_id) or {}
        module_key = str(entry.get("moduleId") or str(entry.get("moduleOrder") or ""))
        if module_key and module_key not in modules:
            modules[module_key] = str(entry.get("moduleTitle") or module_key)

    return {
        "courseId": row.id,
        "courseCode": row.course_code,
        "title": row.title,
        "description": row.description or "",
        "coverUrl": row.cover_url,
        "moduleCount": len(modules) or int(meta.get("moduleCount") or 0),
        "sectionCount": int(meta.get("sectionCount") or 0),
        "topicCount": len(playable),
        "firstTopicId": playable[0] if playable else "",
        "hasTests": bool(meta.get("hasTests")),
        "updateTime": row.update_time.isoformat() if row.update_time else None,
    }


def _collect(db: Session, rows: List[Course]) -> List[Dict[str, Any]]:
    cards: List[Dict[str, Any]] = []
    for row in rows:
        content = content_repo.get_by_course_id(db, row.id)
        playable = _playable_topics(content)
        if not playable:
            continue
        cards.append(_card(row, content, playable))
    return cards


@router.get("/courses", response_model=StandardResponse[Dict[str, Any]])
def list_student_courses(db: Session = Depends(get_db)) -> StandardResponse[Dict[str, Any]]:
    """可进入的课程列表：内置示例课程固定排第一，教师端发布的课程按更新时间倒序。"""
    rows = course_repo.list_all(db, status=None)
    rows.sort(key=lambda item: item.update_time or item.create_time, reverse=True)
    cards = [dict(BUILTIN_COURSE_CARD)]
    cards.extend(_collect(db, rows))
    return _ok({"courses": cards})


@router.get("/courses/resolve", response_model=StandardResponse[Dict[str, Any]])
def resolve_student_course(code: str = Query(..., description="课程编码，如 GEN-xxxx"),
                           db: Session = Depends(get_db)) -> StandardResponse[Dict[str, Any]]:
    """按课程编码导入：返回与列表项一致的结构。"""
    row = course_repo.get_by_code(db, code)
    if row is None:
        return StandardResponse(code=404, message=f"没有找到课程编码 {code}")
    content = content_repo.get_by_course_id(db, row.id)
    playable = _playable_topics(content)
    if not playable:
        return StandardResponse(code=404, message="这门课还没有可学习的内容，请让老师在教师端重新生成")
    return _ok(_card(row, content, playable))


@router.get("/courses/{course_id}/outline", response_model=StandardResponse[Dict[str, Any]])
def get_student_outline(course_id: int, db: Session = Depends(get_db)) -> StandardResponse[Dict[str, Any]]:
    """课程大纲：模块 → 小节（topic id），供卡片展开与切换用。"""
    row = course_repo.get_by_id(db, course_id)
    if row is None:
        return StandardResponse(code=404, message=f"课程不存在: {course_id}")
    content = content_repo.get_by_course_id(db, row.id)
    playable = _playable_topics(content)
    if not playable:
        return StandardResponse(code=404, message="这门课还没有可学习的内容")

    knowledge = content.knowledge_dict if isinstance(content.knowledge_dict, dict) else {}
    modules: List[Dict[str, Any]] = []
    index: Dict[str, Dict[str, Any]] = {}
    for topic_id in playable:
        entry = knowledge.get(topic_id) or {}
        module_key = str(entry.get("moduleId") or entry.get("moduleOrder") or topic_id)
        module = index.get(module_key)
        if module is None:
            module = {
                "moduleId": module_key,
                "title": str(entry.get("moduleTitle") or module_key),
                "order": int(entry.get("moduleOrder") or 0),
                "sections": [],
            }
            index[module_key] = module
            modules.append(module)
        module["sections"].append({
            "topicId": topic_id,
            "title": str(entry.get("title") or topic_id),
            "order": int(entry.get("sectionOrder") or entry.get("order") or 0),
        })

    return _ok({
        "courseId": row.id,
        "title": row.title,
        "modules": modules,
    })
