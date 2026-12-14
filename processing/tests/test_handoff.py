"""檢討包交給教練與收回。全部是合成資料。"""

import json
import shutil
import zipfile

import pytest

from drr.handoff import HandoffError, receive, share
from drr.package import Package, read_json, write_json


def comment(cid, time, rev=1, text=""):
    return {"id": cid, "time": time, "file": f"comments/{cid}-{rev}.webm", "duration": 3.0, "text": text, "createdAt": ""}


def put_comments(root, comments):
    write_json(root / "comments.json", {"schema": 1, "comments": comments})
    (root / "comments").mkdir(exist_ok=True)
    for c in comments:
        (root / c["file"]).write_bytes(c["file"].encode())


def edit(path, **kw):
    write_json(path, {**read_json(path), **kw})


@pytest.fixture
def mine(tmp_path):
    root = tmp_path / "mine" / "場次A"
    root.mkdir(parents=True)
    (root / "audio.m4a").write_bytes(b"audio")
    write_json(root / "match.json", {"schema": 1, "format": "xuxi", "topic": "", "teams": {"pro": "", "con": ""}})
    write_json(root / "timeline.json", {"schema": 1, "duration": 60.0, "stages": []})
    write_json(root / "transcript.json", {"segments": []})
    put_comments(root, [comment("c-1", 10, text="有文字"), comment("c-2", 20)])
    (root / "work").mkdir()
    (root / "work" / "secret.wav").write_bytes(b"x")
    (root / "timeline.json.before-ai").write_text("{}")
    return root


@pytest.fixture
def coach(mine, tmp_path):
    """教練解壓縮後的資料夾"""
    with zipfile.ZipFile(share(Package(mine), tmp_path / "out")) as z:
        z.extractall(tmp_path / "coach")
    return tmp_path / "coach" / "場次A"


def ids(root):
    return {c["id"]: c["file"] for c in read_json(root / "comments.json")["comments"]}


def test_share_only_needed_files(coach):
    got = {str(p.relative_to(coach)) for p in coach.rglob("*") if p.is_file()}
    assert got == {"match.json", "timeline.json", "transcript.json", "audio.m4a", "handoff.json",
                   "comments.json", "comments/c-1-1.webm", "comments/c-2-1.webm"}


def test_nothing_changed(mine, coach):
    # 瀏覽器重寫過但內容一樣（60.0 → 60）也不算改過
    (coach / "timeline.json").write_text(json.dumps({"stages": [], "duration": 60, "schema": 1}))
    r = receive(Package(mine), coach)
    assert not r.changed and not r.warnings and r.backup is None


def test_coach_adds_rerecords_and_edits(mine, coach):
    put_comments(coach, [comment("c-1", 10, rev=2), comment("c-2", 20), comment("c-3", 5)])
    edit(coach / "timeline.json", stages=[{"id": "pro1"}])
    before = (mine / "timeline.json").read_text()
    r = receive(Package(mine), coach)
    assert (r.added, r.rerecorded, r.edited, r.warnings) == (1, 1, ["環節與換邊"], [])
    assert ids(mine) == {"c-3": "comments/c-3-1.webm", "c-1": "comments/c-1-2.webm", "c-2": "comments/c-2-1.webm"}
    assert (mine / "comments/c-1-2.webm").read_bytes() == b"comments/c-1-2.webm"
    assert (mine / "comments/c-1-1.webm").exists()  # 舊錄音不刪
    assert (r.backup / "timeline.json").read_text() == before
    # 再收一次不會重複
    assert not receive(Package(mine), coach).changed


def test_local_changes_after_share_survive(mine, coach):
    # 這邊：轉好 c-1 的文字、刪 c-2、新增 c-9、改環節。教練：只改場次資訊、錄 c-3
    put_comments(mine, [comment("c-1", 10, text="新文字"), comment("c-9", 50)])
    edit(mine / "timeline.json", stages=[{"id": "mine"}])
    edit(coach / "match.json", topic="測試辯題")
    put_comments(coach, [comment("c-1", 10), comment("c-2", 20), comment("c-3", 30)])
    r = receive(Package(mine), coach)
    assert r.edited == ["場次資訊"] and not r.warnings
    assert list(ids(mine)) == ["c-1", "c-3", "c-9"]
    assert read_json(mine / "comments.json")["comments"][0]["text"] == "新文字"
    assert read_json(mine / "timeline.json")["stages"] == [{"id": "mine"}]


def test_conflicts_keep_local_and_warn(mine, coach):
    edit(mine / "timeline.json", stages=[{"id": "mine"}])
    edit(coach / "timeline.json", stages=[{"id": "coach"}])
    put_comments(mine, [comment("c-1", 10, rev=5), comment("c-2", 20)])
    put_comments(coach, [comment("c-1", 10, rev=6)])  # c-2 被教練刪掉
    r = receive(Package(mine), coach)
    assert not r.changed and len(r.warnings) == 3
    assert ids(mine) == {"c-1": "comments/c-1-5.webm", "c-2": "comments/c-2-1.webm"}


def test_old_copy_returned_after_resend(mine, coach, tmp_path):
    # 送出後這邊改了環節又重送一份；教練交回的是沒改過的舊版
    edit(mine / "timeline.json", stages=[{"id": "mine"}])
    share(Package(mine), tmp_path / "out2")
    assert not receive(Package(mine), coach).changed


def test_bad_comment_path_is_skipped(mine, coach):
    (coach / "x.webm").write_bytes(b"x")
    bad = [{**comment("c-8", 30), "file": f} for f in ("comments/../x.webm", "/etc/hosts", "comments/missing.webm")]
    for c in bad:
        write_json(coach / "comments.json", {"comments": [comment("c-1", 10), comment("c-2", 20), c]})
        r = receive(Package(mine), coach)
        assert not r.changed and len(r.warnings) == 1


def test_zip_with_extra_folder(mine, coach, tmp_path):
    put_comments(coach, [comment("c-1", 10), comment("c-2", 20), comment("c-3", 30)])
    wrap = tmp_path / "wrap" / "下載"
    wrap.mkdir(parents=True)
    shutil.copytree(coach, wrap / "場次A (1)")
    z = shutil.make_archive(str(tmp_path / "back"), "zip", tmp_path / "wrap")
    assert receive(Package(mine), tmp_path / "back.zip").added == 1
    assert z


def test_wrong_match_or_incomplete(mine, coach):
    (mine / "audio.m4a").write_bytes(b"other")
    with pytest.raises(HandoffError, match="不是同一場"):
        receive(Package(mine), coach)
    (coach / "handoff.json").unlink()
    with pytest.raises(HandoffError, match="整個檢討包資料夾"):
        receive(Package(mine), coach)
