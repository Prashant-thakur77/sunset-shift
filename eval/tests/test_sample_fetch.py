import json
import random
from pathlib import Path
from typing import Any, Dict, List

import pytest

import common
import fetch_dataset
import sample


def make_rows(count: int = 60, license_name: str = "MIT") -> List[Dict[str, Any]]:
    return [
        {
            "repo": f"org{i % 7}/repo{i:03d}",
            "base_commit": f"{i:040x}",
            "num_java_files": i,
            "num_loc": 100 + i,
            "num_pom_xml": 1,
            "num_src_test_java_files": 1,
            "num_test_cases": 5 + i,
            "license": license_name if i % 2 else "Apache-2.0",
        }
        for i in range(count)
    ]


def write_rows(path: Path, rows: List[Dict[str, Any]]) -> Path:
    path.write_text(json.dumps(rows), encoding="utf-8")
    return path


def test_same_seed_same_bytes(work: Path) -> None:
    data = write_rows(work / "rows.json", make_rows())
    a = sample.run(7, data, work / "a")
    b = sample.run(7, data, work / "b")
    assert a[0].read_bytes() == b[0].read_bytes()
    assert a[1].read_bytes() == b[1].read_bytes()
    c = sample.run(8, data, work / "c")
    assert a[0].read_bytes() != c[0].read_bytes()


def test_input_order_does_not_matter(work: Path) -> None:
    rows = make_rows()
    shuffled = list(rows)
    random.Random(3).shuffle(shuffled)
    a = sample.run(1, write_rows(work / "a.json", rows), work / "a")
    b = sample.run(1, write_rows(work / "b.json", shuffled), work / "b")
    assert a[0].read_bytes() == b[0].read_bytes()


def test_sizes_shape_and_no_overlap(work: Path) -> None:
    data = write_rows(work / "rows.json", make_rows())
    held, dev, excluded = sample.run(2, data, work)
    h = json.loads(held.read_text())
    d = json.loads(dev.read_text())
    assert (len(h["rows"]), len(d["rows"]), excluded) == (30, 6, 0)
    assert not {r["repo"] for r in h["rows"]} & {r["repo"] for r in d["rows"]}
    assert set(h) == {"dataset", "revision", "seed", "excluded_by_licence", "rows"}
    assert set(h["rows"][0]) == {"repo", "base_commit", "license", "num_test_cases", "num_loc"}
    assert h["revision"] == common.DATASET_REVISION and h["seed"] == 2


def test_licence_outside_list_is_dropped_and_counted(work: Path) -> None:
    rows = make_rows(50)
    rows[0]["license"] = "Proprietary"
    rows[1]["license"] = None
    rows[2]["license"] = " mit "
    data = write_rows(work / "rows.json", rows)
    held, dev, excluded = sample.run(1, data, work)
    assert excluded == 2
    assert json.loads(held.read_text())["excluded_by_licence"] == 2
    drawn = {r["repo"] for r in json.loads(held.read_text())["rows"] + json.loads(dev.read_text())["rows"]}
    assert rows[0]["repo"] not in drawn and rows[1]["repo"] not in drawn


def test_too_few_rows_and_bad_file(work: Path) -> None:
    with pytest.raises(common.HarnessError):
        sample.run(1, write_rows(work / "few.json", make_rows(10)), work)
    (work / "obj.json").write_text("{}")
    with pytest.raises(common.HarnessError):
        sample.run(1, work / "obj.json", work)


def test_revision_sidecar_and_main(work: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    data = write_rows(work / "rows.json", make_rows())
    (work / "rows.revision").write_text("abc123\n")
    monkeypatch.setattr(sample, "EVAL_DIR", work)
    assert sample.main(["--seed", "4", "--dataset", str(data)]) == 0
    assert json.loads((work / "samples" / "dev-4.json").read_text())["revision"] == "abc123"
    assert "excluded by licence: 0" in capsys.readouterr().out
    assert sample.main(["--seed", "4", "--dataset", str(work / "missing.json")]) == 1


PAGE = {
    "rows": [
        {"row_idx": 0, "row": dict(make_rows(1)[0], extra="x"), "truncated_cells": []},
        {"row_idx": 1, "row": make_rows(2)[1], "truncated_cells": []},
    ]
}


def test_parse_page_keeps_known_keys() -> None:
    rows = fetch_dataset.parse_page(PAGE)
    assert [set(r) for r in rows] == [set(fetch_dataset.ROW_KEYS)] * 2


@pytest.mark.parametrize(
    "page", [{}, {"rows": [1]}, {"rows": [{"row": {"repo": "a/b"}}]}], ids=["none", "notdict", "missing"]
)
def test_parse_page_errors(page: Dict[str, Any]) -> None:
    with pytest.raises(common.HarnessError):
        fetch_dataset.parse_page(page)


def fake_fetch(url: str) -> Dict[str, Any]:
    if url.startswith(fetch_dataset.INFO_API):
        return {"sha": "deadbeef"}
    offset = int(url.split("offset=")[1].split("&")[0])
    return {"rows": [{"row": r} for r in make_rows(300)[offset : offset + 100]]}


def test_run_writes_rows_and_revision(work: Path) -> None:
    out = work / "selected-test.json"
    assert fetch_dataset.run(out, fake_fetch) == 300
    assert len(json.loads(out.read_text())) == 300
    assert (work / "selected-test.revision").read_text().strip() == "deadbeef"
    assert "length=100" in fetch_dataset.page_url(0)


def test_fetch_errors(work: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    with pytest.raises(common.HarnessError):
        fetch_dataset.fetch_all(lambda url: {"rows": []})
    with pytest.raises(common.HarnessError):
        fetch_dataset.fetch_revision(lambda url: {})
    monkeypatch.setattr(fetch_dataset, "http_get_json", fake_fetch)
    assert fetch_dataset.main(["--out", str(work / "o.json")]) == 0
    monkeypatch.setattr(fetch_dataset, "http_get_json", lambda url: {})
    assert fetch_dataset.main(["--out", str(work / "p.json")]) == 1


def test_http_get_json_reads_response(monkeypatch: pytest.MonkeyPatch) -> None:
    class Response:
        def __enter__(self) -> "Response":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def read(self) -> bytes:
            return b'{"ok": 1}'

    seen: List[float] = []

    def fake_open(request: Any, timeout: float) -> Response:
        seen.append(timeout)
        return Response()

    monkeypatch.setattr(fetch_dataset.urllib.request, "urlopen", fake_open)
    assert fetch_dataset.http_get_json("https://example.invalid/x") == {"ok": 1}
    assert seen == [fetch_dataset.TIMEOUT_S]


def test_common_cap_and_names(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = work / "root"
    (root / "config").mkdir(parents=True)
    (root / "config" / "budget.json").write_text('{"nightUsd": null, "repoUsd": 3}')
    monkeypatch.delenv("REPO_BUDGET_USD")
    assert common.repo_cap_usd(root) == 3.0
    monkeypatch.setenv("REPO_BUDGET_USD", "2")
    assert common.repo_cap_usd(root) == 2.0
    monkeypatch.setenv("REPO_BUDGET_USD", "x")
    with pytest.raises(common.HarnessError):
        common.repo_cap_usd(root)
    (root / "config" / "budget.json").write_text('{"repoUsd": null}')
    monkeypatch.delenv("REPO_BUDGET_USD")
    with pytest.raises(common.HarnessError, match="no per-repository cap"):
        common.repo_cap_usd(root)
    assert common.parse_arms("D,A,A") == ["A", "D"]
    for bad in ("", "C"):
        with pytest.raises(common.HarnessError):
            common.parse_arms(bad)
    assert common.cell_name("a/b", "A", 2) == "a__b.A.2"
    assert common.compare_text("a", "b") == -1
    monkeypatch.setenv("SUNSET_MB_DATASET", str(work / "d.json"))
    monkeypatch.setenv("SUNSET_MB_SRC", str(work / "src"))
    assert common.dataset_path() == work / "d.json" and common.mb_src() == work / "src"
    monkeypatch.delenv("SUNSET_MB_DATASET")
    monkeypatch.delenv("SUNSET_MB_SRC")
    assert common.dataset_path() == work / "mb" / "selected-test.json"
    assert common.mb_src() == work / "mb" / "src"
    monkeypatch.delenv("SUNSET_HOME")
    assert common.sunset_home().name == "sunset-shift"
    monkeypatch.setenv("SUNSET_HOME", str(work))
    target = work / "x" / "f.txt"
    with pytest.raises(TypeError):
        common.atomic_write(target, 5)  # type: ignore[arg-type]
    assert not list(target.parent.glob("*.tmp"))
