"""
全局测试夹具：所有测试一律跑在临时数据库上，绝不碰 app/db/database.db。

背景：tests/test_progress_endpoint.py 的夹具会对 engine 执行 Base.metadata.drop_all()，
而 engine 默认指向开发库。在运行中的后端容器里跑一次 pytest，就会把真实数据全部清空。
这里在导入任何 app 模块之前把 DATABASE_URL 指到临时文件，从根上隔离。
"""

import os
import pathlib
import tempfile

_TEST_DB_DIR = tempfile.mkdtemp(prefix="ats_test_db_")
_TEST_DB_PATH = pathlib.Path(_TEST_DB_DIR) / "test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{_TEST_DB_PATH.as_posix()}"

import pytest  # noqa: E402

from app.db.base_class import Base  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def _prepare_isolated_database():
    """会话开始时建表，结束时清理。engine 此时已经指向临时库。"""
    from app.db.database import engine

    assert "ats_test_db_" in str(engine.url), f"测试引擎没有指向临时库: {engine.url}"
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)
