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


ROSTER = """# Example:
#
# repos:
#   - repo: example-org/Repo001

repos:
  - repo: sunset-shift-fleet/REPO003
    packs: [java17]
    branch: sunset-base
  - repo: "sunset-shift-fleet/Repo005"  # quoted, with a comment
    packs: [java17]
"""


def test_exclude_roster_drops_fleet_names_in_any_case(work: Path) -> None:
    roster = work / "roster.yml"
    roster.write_text(ROSTER)
    assert sample.read_roster_names(roster) == {"repo003", "repo005"}
    data = write_rows(work / "rows.json", make_rows())
    path, excluded, in_fleet = sample.run_fresh(3, data, roster, work, size=58)
    assert path == work / "fresh-3.json"
    assert (excluded, in_fleet) == (0, 2)
    doc = json.loads(path.read_text())
    assert doc["excluded_in_fleet"] == 2 and doc["size"] == 58 and doc["seed"] == 3
    drawn = {r["repo"] for r in doc["rows"]}
    assert len(drawn) == 58
    assert "org3/repo003" not in drawn and "org5/repo005" not in drawn
    assert "org1/repo001" in drawn  # only in a commented example
    assert sorted(p.name for p in work.glob("*-3.json")) == ["fresh-3.json"]
    again = sample.run_fresh(3, data, roster, work / "again", size=58)[0]
    assert again.read_bytes() == path.read_bytes()
    with pytest.raises(common.HarnessError, match="58 are needed"):
        sample.run_fresh(3, write_rows(work / "r2.json", make_rows(59)), roster, work, size=58)


def test_real_roster_is_read() -> None:
    assert sample.ROSTER_PATH == common.EVAL_DIR.parent / "config" / "roster.yml"
    names = sample.read_roster_names(sample.ROSTER_PATH)
    assert "es6draft" in names and "sqlmask" in names


def test_exclude_roster_takes_no_value(work: Path, capsys: Any) -> None:
    data = write_rows(work / "rows.json", make_rows())
    with pytest.raises(SystemExit):
        sample.main(["--seed", "1", "--dataset", str(data), "--exclude-roster", "x.yml"])
    assert "unrecognized arguments: x.yml" in capsys.readouterr().err


# Read before any test points SUNSET_HOME at a scratch folder.
REAL_DATASET = common.dataset_path()


@pytest.mark.skipif(not REAL_DATASET.is_file(), reason="the MigrationBench dataset is not on this machine")
def test_real_roster_reproduces_fresh_3(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    committed = common.EVAL_DIR / "samples" / "fresh-3.json"
    # The dataset is read only from below SUNSET_HOME, which is `work` here: copy it in.
    dataset = work / REAL_DATASET.name
    dataset.write_bytes(REAL_DATASET.read_bytes())
    side = REAL_DATASET.with_name(REAL_DATASET.stem + ".revision")
    if side.is_file():
        (work / side.name).write_bytes(side.read_bytes())
    monkeypatch.setattr(sample, "EVAL_DIR", work)
    args = ["--seed", "3", "--dataset", str(dataset), "--size", "20", "--exclude-roster"]
    assert sample.main(args) == 0
    assert (work / "samples" / "fresh-3.json").read_bytes() == committed.read_bytes()


def test_empty_roster_is_an_error(work: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    roster = work / "roster.yml"
    roster.write_text("# repos:\n#   - repo: a/b\nrepos: []\n  - repo: no-owner\n")
    with pytest.raises(common.HarnessError, match="no `repo: owner/name` entries"):
        sample.read_roster_names(roster)
    data = write_rows(work / "rows.json", make_rows())
    monkeypatch.setattr(sample, "ROSTER_PATH", roster)
    args = ["--seed", "1", "--dataset", str(data), "--exclude-roster"]
    assert sample.main(args) == 1
    assert "no `repo: owner/name` entries" in capsys.readouterr().err
    assert not (work / "samples").exists()


def test_size_option(work: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    data = write_rows(work / "rows.json", make_rows())
    held, dev, _ = sample.run(2, data, work, size=5)
    assert len(json.loads(held.read_text())["rows"]) == 5
    assert len(json.loads(dev.read_text())["rows"]) == 6
    with pytest.raises(common.HarnessError):
        sample.draw(make_rows(), 1, 0)
    for bad in ("0", "-1", "x"):
        with pytest.raises(SystemExit):
            sample.main(["--seed", "1", "--dataset", str(data), "--size", bad])
    roster = work / "roster.yml"
    roster.write_text(ROSTER)
    monkeypatch.setattr(sample, "EVAL_DIR", work)
    monkeypatch.setattr(sample, "ROSTER_PATH", roster)
    args = ["--seed", "9", "--dataset", str(data), "--exclude-roster", "--size", "4"]
    assert sample.main(args) == 0
    out = capsys.readouterr().out
    assert "excluded in fleet: 2" in out and "fresh-9.json" in out
    assert len(json.loads((work / "samples" / "fresh-9.json").read_text())["rows"]) == 4
    assert sorted(p.name for p in (work / "samples").iterdir()) == ["fresh-9.json"]


def test_default_output_unchanged(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The draw as it was before --size and --exclude-roster, byte for byte."""
    rows = make_rows()
    data = write_rows(work / "rows.json", rows)
    monkeypatch.setattr(sample, "EVAL_DIR", work)
    assert sample.main(["--seed", "5", "--dataset", str(data)]) == 0
    ordered = sorted(rows, key=lambda r: str(r["repo"]))
    picked = random.Random(5).sample(ordered, 36)

    def expected(part: List[Dict[str, Any]]) -> str:
        return common.dump_json(
            {
                "dataset": common.DATASET_NAME,
                "revision": common.DATASET_REVISION,
                "seed": 5,
                "excluded_by_licence": 0,
                "rows": [{k: r[k] for k in sample.KEPT_KEYS} for r in part],
            }
        )

    assert (work / "samples" / "heldout-5.json").read_text(encoding="utf-8") == expected(picked[:30])
    assert (work / "samples" / "dev-5.json").read_text(encoding="utf-8") == expected(picked[30:])
    assert sample.main(["--seed", "5", "--dataset", str(data), "--size", "30"]) == 0
    assert (work / "samples" / "heldout-5.json").read_text(encoding="utf-8") == expected(picked[:30])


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
