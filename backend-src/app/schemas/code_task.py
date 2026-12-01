"""编程题判题的请求/响应 DTO。

判题本身在 OJ 服务里做（带 gcc/g++/javac 的容器），这里只做一次转发与落库。
"""
from typing import Any, Dict, List

from pydantic import BaseModel, Field


class CodeRunRequest(BaseModel):
    """学生提交的代码。语言由题目决定，不接受前端指定，避免跑偏。"""
    participant_id: str = Field(..., description="参与者ID")
    topic_id: str = Field(..., description="小节 topic id")
    code: str = Field(..., min_length=1, description="学生代码")


class CodeRunResponse(BaseModel):
    """判题结果：整体状态 + 每个测试点的明细。"""
    topic_id: str
    language: str
    status: str = Field(..., description="AC / WA / CE / RE / TLE / MLE / SE")
    message: str = ""
    passed: bool = Field(..., description="是否全部测试点通过")
    passed_count: int = 0
    total: int = 0
    time_ms: int = 0
    memory_kb: int = 0
    cases: List[Dict[str, Any]] = Field(default_factory=list)
