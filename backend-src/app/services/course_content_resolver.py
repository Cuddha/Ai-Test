"""课程内容解析：学生端与 AI 对话链路共用的唯一内容入口。

历史原因，内容只有一条来源：app/data/{learning_content,test_tasks}/{topic}.json 里的
18 个内置示例 topic。教师端生成的课程落在 courses / course_content 两张表里，需要
按 topic_id 取出来转成同样的结构，学生端才认得。

解析顺序：
  1. 静态 topic（1_1 这种）→ 直接读文件；
  2. 否则按 {course_code}_{模块}_{小节} 解析 → 查库 → 从 knowledge_dict 里取该 topic；
  3. 库里没有（或是改造前的残缺课程）→ 回退读文件；
  4. 都没有 → 404，detail 说明原因。

注意：这里不做缓存。重新发布课程会改写 knowledge_dict，没有可靠的失效键；
18 条 JSON 的解析成本可以忽略。
"""
from __future__ import annotations

import logging
import re
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.crud.crud_course import course as course_repo
from app.crud.crud_course import course_content as content_repo
from app.db.database import SessionLocal
from app.schemas.content import (
    CodeContent,
    LearningContent,
    LevelInfo,
    SelectElementInfo,
    TestTask,
)
from app.services.content_loader import load_json_content
from app.services.course_generation.structure import (
    FAILED_BODY_SENTINEL,
    LEVELS_PER_SECTION,
    is_static_topic_id,
    parse_topic_id,
)

logger = logging.getLogger(__name__)

# 库里有课程但该小节还没生成出正文时，给学生端一句可读的说明（不能返回空 levels，
# LearningContent.levels 的 min_length 是 1，空数组会直接 500）。
PENDING_LEVEL_TEXT = "本节内容尚未生成。可以先看其他小节，或请老师在教师端重新生成这门课程。"

_HEADING_RE = re.compile(r"^#{1,3}\s+(.+)$", re.MULTILINE)


@contextmanager
def _session(db: Optional[Session]) -> Iterator[Session]:
    """有会话就直接用，没有就自己开一个（content 端点与 celery 任务都能复用）。"""
    if db is not None:
        yield db
        return
    with SessionLocal() as own:
        yield own


def _load_course_topic(db: Session, topic_id: str) -> Optional[Dict[str, Any]]:
    """按 topic_id 从库里取该小节的原始数据；取不到返回 None。"""
    parsed = parse_topic_id(topic_id)
    if parsed is None:
        return None
    course_code, module_index, section_index = parsed

    row = course_repo.get_by_code(db, course_code)
    if row is None:
        return None
    content = content_repo.get_by_course_id(db, row.id)
    if content is None:
        return None
    knowledge = content.knowledge_dict if isinstance(content.knowledge_dict, dict) else {}
    entry = knowledge.get(topic_id)
    if not isinstance(entry, dict):
        return None

    # 在会话内把需要的字段全部取成普通对象，避免 ORM 实例脱离会话后惰性加载报错
    return {
        "course_id": row.id,
        "course_code": row.course_code,
        "course_title": row.title,
        "knowledge": knowledge,
        "entry": dict(entry),
        "module_index": module_index,
        "section_index": section_index,
        "scenes": (content.scenes or {}).get("scenes") if isinstance(content.scenes, dict) else None,
    }


# ------------------------------ levels ------------------------------

def split_markdown_levels(markdown: str, count: int = LEVELS_PER_SECTION) -> List[str]:
    """把一段讲义 markdown 切成 count 段，供四张讲解卡使用。

    优先按二级/三级标题切；标题不够就按空行分块后再均分；都不行就整段塞第一张卡。
    """
    text = (markdown or "").strip()
    if not text:
        return []

    parts: List[str] = []
    matches = list(_HEADING_RE.finditer(text))
    if len(matches) >= 2:
        for index, match in enumerate(matches):
            start = match.start()
            end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
            chunk = text[start:end].strip()
            if chunk:
                parts.append(chunk)
    if len(parts) < count:
        blocks = [block.strip() for block in re.split(r"\n\s*\n", text) if block.strip()]
        if len(blocks) > len(parts):
            merged: List[str] = []
            size = max(1, len(blocks) // count)
            for i in range(count):
                chunk = "\n\n".join(blocks[i * size:(i + 1) * size]) if i < count - 1 else "\n\n".join(blocks[i * size:])
                if chunk.strip():
                    merged.append(chunk.strip())
            parts = merged or parts

    if not parts:
        parts = [text]
    return parts[:count]


def _levels_from_raw(raw: Any) -> List[str]:
    """entry['levels'] 已经是标准形态时取出正文；含占位正文的条目丢弃。"""
    if not isinstance(raw, list):
        return []
    out: List[str] = []
    for item in raw[:LEVELS_PER_SECTION]:
        description = (str(item.get("description") or "") if isinstance(item, dict) else str(item or "")).strip()
        if not description or FAILED_BODY_SENTINEL in description:
            continue
        out.append(description)
    return out


def _levels_from_scenes(scenes: Any, module_key: str) -> List[str]:
    """该模块的 slides 场景（每页一段讲解）→ 四张卡的正文。"""
    if not isinstance(scenes, list) or not module_key:
        return []
    prefix = f"{module_key}-"
    for scene in scenes:
        if not isinstance(scene, dict) or scene.get("type") != "slides":
            continue
        if not str(scene.get("key") or "").startswith(prefix):
            continue
        out: List[str] = []
        for page in (scene.get("slides") or [])[:LEVELS_PER_SECTION]:
            if not isinstance(page, dict):
                continue
            title = str(page.get("title") or "").strip()
            body = str(page.get("content") or "").strip()
            if not body:
                continue
            out.append(f"**{title}**\n\n{body}" if title else body)
        if out:
            return out
    return []


def _paragraph_groups(text: str) -> List[str]:
    """按空行分段，但把未闭合的代码围栏并进同一组，避免从代码块中间切开。"""
    blocks = [block.strip() for block in re.split(r"\n\s*\n", text) if block.strip()]
    groups: List[str] = []
    buffer: List[str] = []
    fences = 0
    for block in blocks:
        fences += block.count("```")
        buffer.append(block)
        if fences % 2 == 0:
            groups.append("\n\n".join(buffer))
            buffer = []
    if buffer:
        groups.append("\n\n".join(buffer))

    # 引导句（以冒号或「如下」结尾）要和紧跟的代码块留在同一段，否则拆开后
    # 一张卡停在「示例代码如下：」，下一张卡开头是一段无头无尾的代码。
    merged: List[str] = []
    for group in groups:
        previous = merged[-1] if merged else ""
        if previous and group.lstrip().startswith("```") and previous.rstrip().endswith(("：", ":", "如下", "如下：")):
            merged[-1] = previous + "\n\n" + group
        else:
            merged.append(group)
    return merged


def _pad_levels(texts: List[str], count: int = LEVELS_PER_SECTION, min_split: int = 240) -> List[str]:
    """不足 count 段时，反复把最长的一段按段落拆成两段。

    生成器有时只写 3 页幻灯片，但学生页固定四张卡，不补齐第四张会露出占位文案。
    拆分以段落为单位，代码围栏整块保留。
    """
    padded = [text for text in texts if text and text.strip()]
    while 0 < len(padded) < count:
        candidates = [i for i, text in enumerate(padded) if len(text) >= min_split]
        split_done = False
        for index in sorted(candidates, key=lambda i: len(padded[i]), reverse=True):
            groups = _paragraph_groups(padded[index])
            if len(groups) < 2:
                continue
            middle = max(1, len(groups) // 2)
            padded[index:index + 1] = [
                "\n\n".join(groups[:middle]),
                "\n\n".join(groups[middle:]),
            ]
            split_done = True
            break
        if not split_done:
            break
    return padded[:count]


def build_levels(entry: Dict[str, Any], scenes: Any = None) -> List[LevelInfo]:
    """四级回退：显式 levels → slides 场景 → 小节正文切分 → 一句占位说明。

    拿到正文后统一补齐到四段（第五章、第六张卡等位置不会空着）。
    """
    texts = _levels_from_raw(entry.get("levels"))
    if not texts:
        texts = _levels_from_scenes(scenes, str(entry.get("moduleId") or ""))
    if not texts:
        body = str(entry.get("bodyMd") or "").strip()
        if body and FAILED_BODY_SENTINEL not in body:
            texts = split_markdown_levels(body)
    if not texts:
        return [LevelInfo(level=1, description=PENDING_LEVEL_TEXT)]

    return [LevelInfo(level=i + 1, description=text)
            for i, text in enumerate(_pad_levels(texts))]


# ------------------------------ sc_all ------------------------------

def _order_key(item: Tuple[str, Dict[str, Any]]) -> Tuple[int, int, str]:
    entry = item[1] if isinstance(item[1], dict) else {}
    module_order = int(entry.get("moduleOrder") or 0)
    section_order = int(entry.get("sectionOrder") or entry.get("order") or 0)
    return module_order, section_order, item[0]


def ordered_topic_ids(knowledge: Dict[str, Any]) -> List[str]:
    """按模块/小节顺序返回 topic id。课程目录与 sc_all 共用这一套排序。"""
    return [topic_id for topic_id, _ in sorted(knowledge.items(), key=_order_key)]


def build_sc_all(knowledge: Dict[str, Any]) -> List[SelectElementInfo]:
    """整门课的 topic 顺序表。学生端按顺序累计可用元素，所以必须显式排序。"""
    out: List[SelectElementInfo] = []
    for topic_id in ordered_topic_ids(knowledge):
        entry = knowledge.get(topic_id) or {}
        if not isinstance(entry, dict):
            continue
        out.append(SelectElementInfo(
            topic_id=topic_id,
            select_element=[str(x) for x in (entry.get("select_element") or [])],
        ))
    return out


# ------------------------------ quiz（非 Web 学科的练习题） ------------------------------

def normalize_questions(raw: Any) -> List[Dict[str, Any]]:
    """把 quiz 场景的题目整理成统一结构；选项少于 2 个或答案越界的题丢弃。"""
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        stem = str(item.get("question") or item.get("stem") or "").strip()
        options = [str(opt).strip() for opt in (item.get("options") or []) if str(opt).strip()]
        if not stem or len(options) < 2:
            continue
        try:
            answer = int(item.get("answer"))
        except (TypeError, ValueError):
            continue
        if not 0 <= answer < len(options):
            continue
        out.append({
            "index": len(out),
            "stem": stem,
            "options": options,
            "answer": answer,
            "explanation": str(item.get("explanation") or "").strip(),
        })
    return out


def extract_quiz_from_scenes(scenes: Any, module_key: str) -> Optional[Dict[str, Any]]:
    """该模块的 quiz 场景 → {title, questions}；没有则 None。"""
    if not isinstance(scenes, list) or not module_key:
        return None
    prefix = f"{module_key}-"
    for scene in scenes:
        if not isinstance(scene, dict) or scene.get("type") != "quiz":
            continue
        if not str(scene.get("key") or "").startswith(prefix):
            continue
        questions = normalize_questions(scene.get("questions"))
        if questions:
            return {"title": str(scene.get("title") or ""), "questions": questions}
    return None


def build_quiz(entry: Dict[str, Any], scenes: Any = None) -> Optional[Dict[str, Any]]:
    """先看发布时存下的 quiz_content，没有再按 moduleId 从场景里现取。"""
    stored = entry.get("quiz_content")
    if isinstance(stored, dict):
        questions = normalize_questions(stored.get("questions"))
        if questions:
            return {"title": str(stored.get("title") or entry.get("title") or ""),
                    "questions": questions}
    return extract_quiz_from_scenes(scenes, str(entry.get("moduleId") or ""))


# ------------------------------ code task（编程题） ------------------------------

# 场景里的语言写法 → 判题服务认的 id
JUDGE_LANGUAGE_ALIASES = {
    "c": "C",
    "c++": "C++",
    "cpp": "C++",
    "java": "Java",
    "python": "Python3",
    "python3": "Python3",
    "py": "Python3",
}


def normalize_judge_language(raw: Any) -> Optional[str]:
    """把课程里的语言名映射成判题服务的语言 id；认不出来返回 None。"""
    key = str(raw or "").strip().lower()
    return JUDGE_LANGUAGE_ALIASES.get(key)


def normalize_test_cases(raw: Any) -> List[Dict[str, str]]:
    """把 testCases 统一成 [{input, expected}]，丢掉两端都空的项。"""
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        stdin = str(item.get("input") or "")
        expected = str(item.get("expected", item.get("output", "")) or "")
        if not stdin and not expected:
            continue
        out.append({"input": stdin, "expected": expected})
    return out


# 编程类课程的名字里基本都会出现这些词；反过来说，化学、数学这类课程
# 即便历史上生成出了 code 场景（早期默认 Python 的遗留），也不该给编程题入口
PROGRAMMING_TITLE_KEYWORDS = (
    "c++", "cpp", "c语言", "c 语言", "java", "python", "javascript",
    "算法", "数据结构", "前端", "网页", "编程", "html", "css", "rust", "go语言",
)


def looks_like_programming_course(*texts: Any) -> bool:
    """按课程/小节标题粗略判断是不是编程类课程。"""
    blob = " ".join(str(text or "") for text in texts).lower()
    return any(keyword in blob for keyword in PROGRAMMING_TITLE_KEYWORDS)


def build_code_task(entry: Dict[str, Any], scenes: Any = None) -> Optional[Dict[str, Any]]:
    """一节的编程题：优先用发布时存下的 code_content，没有再按 moduleId 从场景取。"""
    payload = entry.get("code_content")
    if not isinstance(payload, dict):
        payload = None
        if isinstance(scenes, list):
            prefix = f"{entry.get('moduleId')}-"
            for scene in scenes:
                if isinstance(scene, dict) and scene.get("type") == "code" \
                        and str(scene.get("key") or "").startswith(prefix):
                    payload = scene
                    break
    if not payload:
        return None

    language = normalize_judge_language(payload.get("language"))
    cases = normalize_test_cases(payload.get("testCases") or payload.get("test_cases"))
    if not language or not cases:
        return None

    return {
        "topic_id": entry.get("topic_id") or "",
        "title": str(payload.get("title") or entry.get("title") or ""),
        "language": language,
        "language_label": str(payload.get("language") or language),
        "description": str(payload.get("description") or ""),
        "initial_code": str(payload.get("initialCode") or payload.get("initial_code") or ""),
        "expected_output": str(payload.get("expectedOutput") or payload.get("expected_output") or ""),
        "cases": cases,
    }


def resolve_code_task(topic_id: str, db: Optional[Session] = None) -> Dict[str, Any]:
    """取本节的编程题；没有就给 404，前端据此决定显示哪种练习。"""
    with _session(db) as session:
        found = _load_course_topic(session, topic_id)

    if found is None:
        raise HTTPException(status_code=404, detail=f"主题'{topic_id}'没有编程题。")

    if not looks_like_programming_course(found.get("course_title"), found["entry"].get("title"), found["entry"].get("moduleTitle")):
        raise HTTPException(status_code=404, detail="本节不是编程类课程，没有编程练习。")

    task = build_code_task(found["entry"], found["scenes"])
    if not task:
        raise HTTPException(status_code=404, detail=f"主题'{topic_id}'还没有生成编程题。")
    return task


# ------------------------------ test task ------------------------------

def normalize_test_payload(raw: Any, topic_id: str, title: str,
                           fallback_description: str = "") -> Optional[Dict[str, Any]]:
    """把库里存的测试数据整理成学生端 TestTask 认识的结构；不可用返回 None。

    兼容三种历史形态：start_code 是字符串、缺少 title/topic_id、描述为空。
    """
    if not isinstance(raw, dict):
        return None
    payload = dict(raw)
    payload["topic_id"] = topic_id
    payload["title"] = str(payload.get("title") or title or topic_id)
    description = str(payload.get("description_md") or fallback_description or "").strip()
    payload["description_md"] = description or f"请完成《{payload['title']}》的练习。"

    start_code = payload.get("start_code")
    if isinstance(start_code, str):
        payload["start_code"] = {"html": start_code, "css": "", "js": ""}
    elif isinstance(start_code, dict):
        payload["start_code"] = {
            "html": str(start_code.get("html") or ""),
            "css": str(start_code.get("css") or ""),
            "js": str(start_code.get("js") or ""),
        }
    else:
        payload["start_code"] = {"html": "", "css": "", "js": ""}

    checkpoints = payload.get("checkpoints")
    if not isinstance(checkpoints, list) or not checkpoints:
        return None

    try:
        TestTask(**payload)
    except Exception as exc:  # 契约不符就不交给前端，避免 500
        logger.warning("topic %s 的测试题不符合 TestTask 契约: %s", topic_id, exc)
        return None
    return payload


def _test_task_from_entry(topic_id: str, entry: Dict[str, Any]) -> Optional[TestTask]:
    raw = entry.get("test_content")
    title = str(entry.get("title") or topic_id)
    payload = normalize_test_payload(raw, topic_id, title, str(entry.get("description") or ""))
    if payload is None:
        return None
    return TestTask(**payload)


# ------------------------------ 对外入口 ------------------------------

def resolve_learning_content(topic_id: str, db: Optional[Session] = None) -> LearningContent:
    """取学习内容：库优先，静态文件兜底。"""
    if is_static_topic_id(topic_id):
        return load_json_content("learning_content", topic_id)

    with _session(db) as session:
        found = _load_course_topic(session, topic_id)

    if found is None:
        # 不是本系统的 topic id，或者课程被删了 —— 退回文件（可能有同名静态内容）
        return load_json_content("learning_content", topic_id)

    entry = found["entry"]
    levels = build_levels(entry, found["scenes"])
    sc_all = build_sc_all(found["knowledge"])
    quiz = build_quiz(entry, found["scenes"])
    code_task = build_code_task(entry, found["scenes"])
    if code_task and not looks_like_programming_course(found.get("course_title"), entry.get("title"), entry.get("moduleTitle")):
        # 非编程学科出现过 code 场景（历史数据），这里不再给学生编程练习入口
        code_task = None
    has_test = bool(entry.get("test_content"))

    title = str(entry.get("title") or topic_id)
    module_title = str(entry.get("moduleTitle") or "").strip()
    if module_title and not title.startswith(module_title):
        title = f"{module_title} · {title}"

    return LearningContent(
        topic_id=topic_id, title=title, levels=levels, sc_all=sc_all,
        has_test=has_test,
        has_quiz=bool(quiz and quiz.get("questions")),
        has_code=bool(code_task),
        detail=str(entry.get("bodyMd") or ""),
    )


def resolve_quiz(topic_id: str, db: Optional[Session] = None) -> Dict[str, Any]:
    """取选择题练习（化学、微积分等非 Web 学科）。没有题就给明确的 404。"""
    with _session(db) as session:
        found = _load_course_topic(session, topic_id)

    if found is None:
        raise HTTPException(status_code=404, detail=f"主题'{topic_id}'没有练习题。")

    quiz = build_quiz(found["entry"], found["scenes"])
    if not quiz or not quiz.get("questions"):
        raise HTTPException(status_code=404, detail=f"主题'{topic_id}'还没有生成练习题。")

    return {
        "topicId": topic_id,
        "title": quiz.get("title") or str(found["entry"].get("title") or topic_id),
        "questions": quiz["questions"],
    }


def resolve_test_task(topic_id: str, db: Optional[Session] = None) -> TestTask:
    """取测试任务：库优先，静态文件兜底；都没有给明确的 404。"""
    if is_static_topic_id(topic_id):
        return load_json_content("test_tasks", topic_id)

    with _session(db) as session:
        found = _load_course_topic(session, topic_id)

    if found is None:
        return load_json_content("test_tasks", topic_id)

    task = _test_task_from_entry(topic_id, found["entry"])
    if task is None:
        raise HTTPException(
            status_code=404,
            detail=f"主题'{topic_id}'还没有可用的测试任务（课程内容未就绪或缺少检查点）。",
        )
    return task


__all__ = [
    "PENDING_LEVEL_TEXT",
    "build_code_task",
    "build_levels",
    "build_quiz",
    "build_sc_all",
    "extract_quiz_from_scenes",
    "normalize_judge_language",
    "normalize_questions",
    "normalize_test_cases",
    "normalize_test_payload",
    "ordered_topic_ids",
    "resolve_learning_content",
    "resolve_code_task",
    "resolve_quiz",
    "resolve_test_task",
    "split_markdown_levels",
]
