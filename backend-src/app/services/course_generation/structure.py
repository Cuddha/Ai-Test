"""课程结构常量与 topic id 规则。

教师端生成的课程要能被学生端消费，必须把「模块 / 小节」映射成 topic id：
学生端学习页、测试页、BKT、进度、行为日志、判题记录全都按 topic_id 记账，
所以 id 必须全局唯一，且只能是 [A-Za-z0-9_-]（知识图谱节点 id 有同样的字符集约束）。

约定：
  topic_id = f"{course_code}_{module_index}_{section_index}"   （下标从 1 开始）
    course_code 形如 GEN-8c8f6cca…，本身可以含下划线与连字符；
    解析时从右往左取两段（两次 rpartition），不会把编码里的下划线误当分隔符。

内置示例课程的静态 topic（1_1 … 6_3）不遵循这个规则，用 STATIC_TOPIC_PATTERN 先拦掉。
"""
from __future__ import annotations

import re
from typing import List, Optional, Tuple

# 目标结构：6 模块 × 3 小节 × 每节 4 张讲解卡
MODULES = 6
SECTIONS_PER_MODULE = 3
LEVELS_PER_SECTION = 4
TOPIC_COUNT = MODULES * SECTIONS_PER_MODULE

# 与 learning_page.html 里写死的四张卡副标题保持一致
LEVEL_TITLES = {1: "基础", 2: "进阶", 3: "高级", 4: "挑战"}

# 生成器写占位正文时的特征串，发布环节据此拒绝残缺课程
FAILED_BODY_SENTINEL = "本章内容生成失败"

# 内置示例课程的静态 topic id，如 1_1、6_3
STATIC_TOPIC_PATTERN = re.compile(r"^\d+_\d+$")


def make_topic_id(course_code: str, module_index: int, section_index: int) -> str:
    """拼 topic id。下标从 1 开始，不做范围校验（便于回填历史数据）。"""
    return f"{course_code}_{module_index}_{section_index}"


def parse_topic_id(topic_id: str) -> Optional[Tuple[str, int, int]]:
    """解析 topic id，返回 (course_code, 模块序号, 小节序号)；不是本规则则返回 None。

    两次 rpartition：编码里带下划线时也能正确切出最后两段数字。
    """
    if not topic_id or STATIC_TOPIC_PATTERN.match(topic_id):
        return None
    head, sep1, section = topic_id.rpartition("_")
    if not sep1 or not section.isdigit():
        return None
    code, sep2, module = head.rpartition("_")
    if not sep2 or not module.isdigit() or not code:
        return None
    return code, int(module), int(section)


def is_static_topic_id(topic_id: str) -> bool:
    """是否为内置示例课程的静态 topic（1_1 这种），走文件而不是走库。"""
    return bool(topic_id) and bool(STATIC_TOPIC_PATTERN.match(topic_id))


def topic_ids(course_code: str, modules: int = MODULES,
              sections: int = SECTIONS_PER_MODULE) -> List[str]:
    """按学习顺序生成整门课的 topic id 列表。"""
    return [make_topic_id(course_code, m, s)
            for m in range(1, modules + 1)
            for s in range(1, sections + 1)]
