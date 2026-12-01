"""选择题练习的提交与判分 DTO。

选择题不像编程题那样需要浏览器沙箱，判分在服务端一次算完即可，
所以这里用同步接口，不走 Celery。
"""
from typing import List, Optional

from pydantic import BaseModel, Field


class QuizAnswer(BaseModel):
    """一道题的作答：index 是题目序号，answer 是选项下标（未作答为 None）。"""
    index: int = Field(..., ge=0, description="题目序号，从 0 开始")
    answer: Optional[int] = Field(None, ge=0, description="选项下标，未作答传 null")


class QuizSubmitRequest(BaseModel):
    """提交选择题答案。"""
    participant_id: str = Field(..., description="参与者ID")
    topic_id: str = Field(..., description="小节 topic id")
    answers: List[QuizAnswer] = Field(default_factory=list, description="逐题作答")


class QuizQuestionResult(BaseModel):
    """单题结果：对错、学生选项、正确答案与解析。"""
    index: int
    correct: bool
    picked: Optional[int] = None
    answer: int
    explanation: str = ""


class QuizSubmitResponse(BaseModel):
    """整份练习的判分结果。"""
    topic_id: str
    total: int
    correct: int
    score: float = Field(..., description="正确率，0~1")
    passed: bool = Field(..., description="是否达到及格线（60%）")
    results: List[QuizQuestionResult]
