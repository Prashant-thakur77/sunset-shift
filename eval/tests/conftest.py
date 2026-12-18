import shutil
import sys
import uuid
from pathlib import Path
from typing import Iterator

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import common  # noqa: E402


@pytest.fixture
def work(monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """A scratch folder below SUNSET_HOME (never /tmp), which is also SUNSET_HOME of the test."""
    base = common.sunset_home() / "tests-py" / uuid.uuid4().hex[:12]
    base.mkdir(parents=True)
    monkeypatch.setenv("SUNSET_HOME", str(base))
    monkeypatch.setenv("REPO_BUDGET_USD", "1")
    yield base
    shutil.rmtree(base, ignore_errors=True)
