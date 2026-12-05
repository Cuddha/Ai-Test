"""按「模块 × 小节」生成课程内容。

与旧的 LlmGenerator 的区别：
  - 结构固定为 6 个模块 × 3 个小节（对齐学生端内置课程的章节目录）；
  - 每个小节产出：4 张纲要卡（levels）+ 一节详细正文（bodyMd）；
  - 按学科分流：编程课只出编程题，非编程学科只出选择题，互不混用。

产物仍是 course.json（units + scenes + knowledgeGraph），发布器按小节读取：
  block.levels  → 学习页的四张纲要卡
  block.bodyPath → 正文文件，测试页左侧的详细内容
  block.quiz / block.code → 本节练习（二选一）
"""
from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

from app.models.course_generation import CourseGenerationJob
from app.services.course_generation import state
from app.services.course_generation.harness import Harness
from app.services.course_generation.llm_generator import _course_type_of, _guess_language_of

logger = logging.getLogger(__name__)

MODULES_PER_COURSE = 6
SECTIONS_PER_MODULE = 3
CARDS_PER_SECTION = 4
QUIZ_PER_SECTION = 3
_MAX_WORKERS = 3
_BODY_DIR = "content"

# 模块标题兜底：LLM 大纲失败时也能凑出 6 个像样的章节名
_FALLBACK_MODULE_NAMES = [
    "入门与基础概念", "核心语法与规则", "常用方法与技巧",
    "进阶用法与组合", "综合应用实践", "常见问题与提升",
]


def _clip(text: Any, limit: int) -> str:
    return str(text or "").strip()[:limit]


class SectionGenerator:
    """6 × 3 结构的课程生成器。"""

    def __init__(self, harness: Harness) -> None:
        self.harness = harness
        self.repo = harness.repo

    # ------------------------------ 入口 ------------------------------

    def generate(self, job: CourseGenerationJob) -> None:
        payload = job.request_payload if isinstance(job.request_payload, dict) else {}
        config = payload.get("config") if isinstance(payload.get("config"), dict) else {}
        topic = _clip(config.get("topic"), 80)
        title = _clip(config.get("title"), 60) or "AI 生成课程"
        description = _clip(config.get("description"), 200)
        lang = _guess_language_of(topic, config)
        kind = "code" if lang else "quiz"          # 编程课出编程题，非编程学科出选择题
        course_code_hint = f"GEN-{job.job_uid}"

        module_titles = self._module_titles(payload, topic, lang)
        self.harness.update_plan(job, [
            {"item": f"模块 {i + 1}：{name}", "type": "chapter", "detail": "生成 3 个小节"}
            for i, name in enumerate(module_titles)
        ] + [{"item": "组装课程并发布", "type": "build", "detail": "写入小节内容"}])
        self.harness.emit(job, state.STAGE_HARNESS, state.EVENT_EPISODE_STARTED,
                          {}, f"开始生成 {len(module_titles)} 个模块的内容")

        drafts = self._expand_modules(job, module_titles, topic, lang, kind)
        units: List[Dict[str, Any]] = []
        scenes: List[Dict[str, Any]] = []

        for module_index, (module_title, draft) in enumerate(zip(module_titles, drafts), start=1):
            unit, unit_scenes = self._build_module(
                job, module_index, module_title, draft, lang, kind)
            units.append(unit)
            scenes.extend(unit_scenes)

        course_json = {
            "title": title,
            "description": description,
            "courseType": _course_type_of(lang),
            "allowedRuntimes": ["web"],
            "units": units,
            "scenes": scenes,
            "knowledgeGraph": self._build_graph(units),
            "generator": "section-v1",
            "courseCodeHint": course_code_hint,
        }
        self.harness.write_workspace_file(
            job, "course.json", json.dumps(course_json, ensure_ascii=False, indent=2))

        self.harness.emit(job, state.STAGE_HARNESS, state.EVENT_EPISODE_FINISHED,
                          {}, "课程内容生成完成，等待发布")
        logger.info("coursegen(section): job=%s modules=%d sections=%d",
                    job.job_uid, len(units), sum(len(u["blocks"]) for u in units))

    # ------------------------------ 大纲 ------------------------------

    def _module_titles(self, payload: Dict[str, Any], topic: str, lang: str) -> List[str]:
        """6 个模块标题：优先教师确认的大纲，其次 LLM，最后兜底标题。"""
        titles = self._outline_titles(payload.get("learning_path"))
        if len(titles) < MODULES_PER_COURSE:
            titles = titles + self._generate_outline(topic, lang, need=MODULES_PER_COURSE - len(titles))
        padded = titles[:MODULES_PER_COURSE]
        for name in _FALLBACK_MODULE_NAMES:
            if len(padded) >= MODULES_PER_COURSE:
                break
            if name not in padded:
                padded.append(name)
        return padded[:MODULES_PER_COURSE]

    @staticmethod
    def _outline_titles(learning_path: Any) -> List[str]:
        if not isinstance(learning_path, dict):
            return []
        out: List[str] = []
        for node in learning_path.get("nodes") or []:
            if isinstance(node, dict) and str(node.get("type") or "chapter") == "chapter":
                name = _clip(node.get("name") or node.get("title"), 20)
                if name:
                    out.append(name)
        return out

    def _generate_outline(self, topic: str, lang: str, need: int) -> List[str]:
        from app.services.llm_gateway import llm_gateway
        if not topic or need <= 0:
            return []
        prompt = (
            "你是课程大纲设计专家。请为下面的主题设计模块大纲。\n"
            f"主题：{topic}\n"
            f"语言方向：{lang or '非编程学科'}\n\n"
            f"严格只输出一个 JSON 数组，共 {need} 个字符串，每项不超过 18 字，"
            "按学习顺序从易到难，覆盖该主题的主要部分。"
        )
        try:
            content = llm_gateway.get_completion_sync(
                system_prompt="你只输出合法 JSON，不输出任何多余文字。",
                messages=[{"role": "user", "content": prompt}],
            )
            parsed = json.loads(_strip_fence(content))
            if isinstance(parsed, list):
                return [_clip(item, 20) for item in parsed if _clip(item, 20)]
        except Exception as exc:
            logger.warning("coursegen(section): outline failed: %s", exc)
        return []

    # ------------------------------ 内容 ------------------------------

    def _expand_modules(self, job: CourseGenerationJob, module_titles: List[str],
                        topic: str, lang: str, kind: str) -> List[Dict[str, Any]]:
        drafts: List[Optional[Dict[str, Any]]] = [None] * len(module_titles)

        def _run(index: int, module_title: str) -> None:
            try:
                drafts[index] = self._generate_module(job, index, module_title, topic, lang, kind)
            except Exception as exc:
                logger.warning("coursegen(section): module %s failed: %s", module_title, exc)
                drafts[index] = {}

        with ThreadPoolExecutor(max_workers=min(_MAX_WORKERS, len(module_titles) or 1)) as pool:
            for index, name in enumerate(module_titles):
                pool.submit(_run, index, name)

        return [draft or {} for draft in drafts]

    def _generate_module(self, job: CourseGenerationJob, index: int, module_title: str,
                         topic: str, lang: str, kind: str) -> Dict[str, Any]:
        from app.services.llm_gateway import llm_gateway
        prompt = _build_module_prompt(index, module_title, topic, lang, kind)
        content = llm_gateway.get_completion_sync(
            system_prompt="你只输出合法 JSON，不输出任何多余文字。",
            messages=[{"role": "user", "content": prompt}],
        )
        self.harness.emit(job, state.STAGE_HARNESS, state.EVENT_EPISODE_FINISHED,
                          {"module": module_title}, f"模块「{module_title}」内容已生成")
        return _parse_module(_strip_fence(content), kind, lang)

    # ------------------------------ 组装 ------------------------------

    def _build_module(self, job: CourseGenerationJob, module_index: int, module_title: str,
                      draft: Dict[str, Any], lang: str, kind: str) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
        unit_key = f"ch{module_index}"
        sections = draft.get("sections") if isinstance(draft.get("sections"), list) else []
        blocks: List[Dict[str, Any]] = []
        scenes: List[Dict[str, Any]] = []

        for section_index in range(1, SECTIONS_PER_MODULE + 1):
            raw = sections[section_index - 1] if section_index - 1 < len(sections) else {}
            section_title = _clip(raw.get("title"), 24) or f"{module_title} · 第 {section_index} 节"
            cards = _normalize_cards(raw.get("cards"), section_title)
            body = str(raw.get("body") or "").strip()
            if not body:
                body = "\n\n".join(f"## {card['title']}\n\n{card['description']}" for card in cards)

            body_path = f"{_BODY_DIR}/{unit_key}_s{section_index}.md"
            self.harness.write_workspace_file(job, body_path, body)

            block: Dict[str, Any] = {
                # 发布契约要求的字段：kind/format/sortOrder
                "kind": "corpus",
                "format": "markdown",
                "sortOrder": section_index,
                "title": section_title,
                "bodyPath": body_path,
                "levels": [{"level": i + 1, "description": card["description"]}
                           for i, card in enumerate(cards)],
                "cardTitles": [card["title"] for card in cards],
            }

            if kind == "quiz":
                block["quiz"] = _normalize_quiz(raw.get("quiz"))
            else:
                block["code"] = _normalize_code(raw.get("code"), lang)

            blocks.append(block)

            # 场景视图（兼容旧播放器）：每节一组 slides，练习按学科二选一
            section_key = f"{unit_key}-s{section_index}"
            scenes.append({
                "key": f"{section_key}-slides",
                "type": "slides",
                "title": section_title,
                "slides": [{"title": card["title"], "content": card["description"]} for card in cards],
            })
            if kind == "quiz" and block.get("quiz"):
                scenes.append({
                    "key": f"{section_key}-quiz",
                    "type": "quiz",
                    "title": f"{section_title} · 测验",
                    "questions": block["quiz"]["questions"],
                })
            if kind == "code" and block.get("code"):
                # block["code"] 里可能自带一个空的 title，展开会覆盖掉下面写的标题，
                # 导致教师端课程目录里"编程"条目没有文字。这里先剔掉，再显式写标题。
                code_payload = {k: v for k, v in block["code"].items() if k != "title"}
                scenes.append({
                    "key": f"{section_key}-code",
                    "type": "code",
                    **code_payload,
                    "title": f"{section_title} · 编程练习",
                })

        return {"key": unit_key, "title": module_title,
                "sortOrder": module_index, "blocks": blocks}, scenes

    @staticmethod
    def _build_graph(units: List[Dict[str, Any]]) -> Dict[str, Any]:
        nodes: List[Dict[str, Any]] = []
        edges: List[Dict[str, Any]] = []
        for unit in units:
            nodes.append({"id": unit["key"], "name": unit["title"], "type": "chapter"})
            prev = None
            for index, block in enumerate(unit.get("blocks") or [], start=1):
                node_id = f"{unit['key']}-s{index}"
                nodes.append({"id": node_id, "name": block["title"], "type": "section"})
                edges.append({"source": unit["key"], "target": node_id, "relation": "包含"})
                if prev:
                    edges.append({"source": prev, "target": node_id, "relation": "前置"})
                prev = node_id
        return {"nodes": nodes, "edges": edges}


# ------------------------------ 提示词与解析 ------------------------------

def _build_module_prompt(index: int, module_title: str, topic: str, lang: str, kind: str) -> str:
    if kind == "quiz":
        lang_hint = "本课程不是编程课：不要输出任何编程语言代码，示例用本学科的表达式、表格或文字步骤。"
        practice_spec = (
            f'- "quiz"：数组，{QUIZ_PER_SECTION} 道单选题，覆盖本节重点，字段：\n'
            '    - "question"：题干（20~80 字）；\n'
            '    - "options"：4 个选项字符串；\n'
            '    - "answer"：正确选项下标（0~3）；\n'
            '    - "explanation"：解析（40~100 字）'
        )
    else:
        lang_hint = f"本课程语言方向为「{lang}」，所有代码示例与编程题都必须使用 {lang}。"
        practice_spec = (
            '- "code"：对象，一道编程题，字段：\n'
            f'    - "language"：「{lang}」；\n'
            '    - "description"：题目要求（30~120 字）；\n'
            '    - "initialCode"：初始代码（含函数骨架/注释占位）；\n'
            '    - "expectedOutput"：期望输出说明（30~80 字）；\n'
            '    - "testCases"：2~3 个测试点，每项 {"input","expected"}，'
            'input 是程序标准输入（多行用 \\n），expected 是标准输出'
        )

    return (
        "你是资深课程设计专家，负责把一节内容设计得既好读又能练。\n"
        f"课程主题：{topic}。{lang_hint}\n"
        f"当前是第 {index + 1} 个模块：「{module_title}」。\n\n"
        f"请为这个模块设计 {SECTIONS_PER_MODULE} 个小节，严格只输出一个 JSON 对象：\n"
        '{"sections": [ ... ]}\n'
        "每个小节包含：\n"
        '- "title"：小节标题（不超过 20 字，具体到知识点，不要写成“第一节”）；\n'
        f'- "cards"：{CARDS_PER_SECTION} 张纲要卡，每张 {{"title": "不超过 14 字", '
        '"description": "60~100 字，说清这一部分讲什么，作为学习页的纲要点"}}；\n'
        '- "body"：本节的详细讲解，Markdown，600~900 字，'
        '用小标题分 2~4 段，含具体例子（示例表达方式见上）；\n'
        f"{practice_spec}\n\n"
        "要求：三个小节由浅入深、互不重复；纲要卡是提纲，正文才是完整讲解，两者不要照抄。"
    )


def _strip_fence(text: Any) -> str:
    raw = str(text or "").strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:]
    return raw.strip()


def _parse_module(text: str, kind: str, lang: str) -> Dict[str, Any]:
    parsed = json.loads(text)
    if isinstance(parsed, dict) and isinstance(parsed.get("sections"), list):
        return parsed
    if isinstance(parsed, list):
        return {"sections": parsed}
    raise ValueError("模块内容不是预期的 JSON 结构")


def _normalize_cards(raw: Any, section_title: str) -> List[Dict[str, str]]:
    cards: List[Dict[str, str]] = []
    if isinstance(raw, list):
        for item in raw[:CARDS_PER_SECTION]:
            if not isinstance(item, dict):
                continue
            title = _clip(item.get("title"), 20)
            desc = str(item.get("description") or item.get("content") or "").strip()
            if title and desc:
                cards.append({"title": title, "description": desc[:400]})
    while len(cards) < CARDS_PER_SECTION:
        idx = len(cards) + 1
        cards.append({
            "title": f"{section_title}（{idx}）",
            "description": f"本节围绕「{section_title}」的第 {idx} 个要点展开，"
                           "具体讲解见下方的本节正文。",
        })
    return cards


def _normalize_quiz(raw: Any) -> Optional[Dict[str, Any]]:
    questions: List[Dict[str, Any]] = []
    if isinstance(raw, list):
        for item in raw[:QUIZ_PER_SECTION]:
            if not isinstance(item, dict):
                continue
            question = _clip(item.get("question"), 160)
            options = [str(opt).strip()[:80] for opt in (item.get("options") or []) if str(opt).strip()]
            try:
                answer = int(item.get("answer"))
            except (TypeError, ValueError):
                continue
            if not question or len(options) < 2 or not 0 <= answer < len(options):
                continue
            questions.append({
                "question": question,
                "options": options[:4],
                "answer": answer,
                "explanation": str(item.get("explanation") or "").strip()[:300],
            })
    return {"questions": questions} if questions else None


def _normalize_code(raw: Any, lang: str) -> Optional[Dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    initial = str(raw.get("initialCode") or "").strip()
    cases = []
    for item in (raw.get("testCases") or [])[:3]:
        if not isinstance(item, dict):
            continue
        expected = str(item.get("expected") or "").strip()
        if expected:
            cases.append({"input": str(item.get("input") or ""), "expected": expected})
    if not initial or not cases:
        return None
    return {
        "language": _clip(raw.get("language") or lang, 20),
        "title": _clip(raw.get("title"), 30),
        "description": _clip(raw.get("description"), 300),
        "initialCode": initial,
        "expectedOutput": _clip(raw.get("expectedOutput"), 300),
        "testCases": cases,
    }
