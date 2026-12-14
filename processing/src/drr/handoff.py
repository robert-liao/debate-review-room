"""檢討包交給教練（share）與收回（receive）。格式見 docs/domain-model.md 的「交付檔」。

交付檔附 handoff.json，記下送出時各檔的雜湊。收回時三方比對（送出時、這邊、教練交回的），
才知道是誰改的：只有教練改過就採用，兩邊都改過就保留這邊的並回報。
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import tempfile
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

from .package import Package, read_json, write_json

AUDIO = "audio.m4a"
MANIFEST = "handoff.json"
# 教練在檢討台可能改到的檔案 → 給人看的名稱
EDITABLE = {
    "timeline.json": "環節與換邊",
    "transcript.json": "字幕與誰在講",
    "match.json": "場次資訊",
}
REQUIRED_KEY = {"timeline.json": "stages", "transcript.json": "segments", "match.json": "format"}
# 意見的錄音檔只能在 comments/ 底下一層：交回的檔案來自別台電腦，不能讓它指到別的地方
COMMENT_FILE = re.compile(r"comments/[A-Za-z0-9_-]+\.(webm|m4a|ogg)")


class HandoffError(Exception):
    pass


@dataclass
class Received:
    added: int = 0
    rerecorded: int = 0
    edited: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    backup: Path | None = None

    @property
    def changed(self) -> bool:
        return bool(self.added or self.rerecorded or self.edited)


def _normalize(x: Any) -> Any:
    """瀏覽器存檔會把 4.0 寫成 4，視為相同。"""
    if isinstance(x, float) and x.is_integer():
        return int(x)
    if isinstance(x, dict):
        return {k: _normalize(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_normalize(v) for v in x]
    return x


def content_hash(data: Any) -> str:
    text = json.dumps(_normalize(data), ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()


def _file_hash(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _comments(root: Path) -> list[dict]:
    path = root / "comments.json"
    return read_json(path)["comments"] if path.exists() else []


def share(pkg: Package, out_dir: Path) -> Path:
    """做出交付檔：一個 zip，解開是一個和檢討包同名的資料夾。"""
    root = pkg.root.resolve()
    for name in (*EDITABLE, AUDIO):
        if not (root / name).is_file():
            raise HandoffError(f"{root} 缺 {name}，不是處理好的檢討包")
    comments = _comments(root)
    for c in comments:
        if not COMMENT_FILE.fullmatch(c["file"]) or not (root / c["file"]).is_file():
            raise HandoffError(f"教練意見的錄音檔有問題：{c['file']}")

    now = datetime.now().astimezone()
    manifest = {
        "schema": 1,
        "createdAt": now.isoformat(timespec="seconds"),
        "audio": _file_hash(root / AUDIO),
        "files": {n: content_hash(read_json(root / n)) for n in EDITABLE},
        "comments": {c["id"]: c["file"] for c in comments},
    }
    names = [*EDITABLE, *(["comments.json"] if comments else []), *(c["file"] for c in comments), AUDIO]
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{root.name}-{now:%Y%m%d-%H%M%S}.zip"
    tmp = out.with_suffix(".zip.tmp")
    try:
        with zipfile.ZipFile(tmp, "w") as z:
            for name in names:
                kind = zipfile.ZIP_DEFLATED if name.endswith(".json") else zipfile.ZIP_STORED
                z.write(root / name, f"{root.name}/{name}", compress_type=kind)
            z.writestr(f"{root.name}/{MANIFEST}", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        tmp.replace(out)
    finally:
        tmp.unlink(missing_ok=True)
    return out


def _unzip(path: Path, dest: Path) -> None:
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            parts = PurePosixPath(info.filename).parts
            if info.is_dir() or "__MACOSX" in parts:
                continue
            z.extract(info, dest)  # extract 會去掉 .. 與開頭的 /


def _locate(root: Path) -> Path:
    """交回的資料夾可能多包一層：找 handoff.json 在哪裡。"""
    found = [p.parent for p in sorted(root.rglob(MANIFEST)) if p.is_file()]
    if not found:
        raise HandoffError(f"找不到 {MANIFEST}：請教練把整個檢討包資料夾傳回來，不要只傳其中幾個檔案")
    if len(found) > 1:
        raise HandoffError("裡面不只一份檢討包，請一次收回一份")
    return found[0]


def _merge_comments(local: list[dict], back: Path, sent: dict[str, str], r: Received) -> tuple[list[dict], list[str]]:
    """回傳合併後的意見與要複製的錄音檔。"""
    merged = {c["id"]: c for c in local}
    copy: list[str] = []
    returned = _comments(back)
    for c in returned:
        cid, file = c["id"], c["file"]
        mine = merged.get(cid)
        if mine and mine["file"] == file:
            continue
        at = f"{int(c['time']) // 60}:{int(c['time']) % 60:02d}"
        if not COMMENT_FILE.fullmatch(file) or (back / file).is_symlink() or not (back / file).is_file():
            r.warnings.append(f"{at} 的意見找不到錄音檔，沒有收")
            continue
        if not mine and sent.get(cid) == file:
            continue  # 送出後這邊刪掉了，教練沒動：維持刪除
        if mine:
            if sent.get(cid) == file:
                continue  # 送出後這邊重錄過，教練沒動：用這邊的
            if sent.get(cid) != mine["file"]:
                r.warnings.append(f"{at} 的意見兩邊都重錄過，保留這邊的")
                continue
            r.rerecorded += 1
        else:
            r.added += 1
        merged[cid] = c
        copy.append(file)
    gone = [c for c in local if c["id"] in sent and c["id"] not in {x["id"] for x in returned}]
    if gone:
        r.warnings.append(f"教練刪掉了 {len(gone)} 則意見，這邊還留著；要刪請在檢討台刪")
    return sorted(merged.values(), key=lambda c: c["time"]), copy


def receive(pkg: Package, source: Path) -> Received:
    """把教練交回的檢討包（資料夾或 zip）併進這邊的檢討包。寫入前先備份。"""
    if not source.exists():
        raise HandoffError(f"找不到 {source}")
    with tempfile.TemporaryDirectory() as tmp:
        if source.is_file():
            if not zipfile.is_zipfile(source):
                raise HandoffError(f"{source} 不是資料夾也不是 zip")
            _unzip(source, Path(tmp))
            source = Path(tmp)
        return _receive(pkg, _locate(source))


def _receive(pkg: Package, back: Path) -> Received:
    root = pkg.root
    r = Received()
    if not (root / AUDIO).is_file():
        raise HandoffError(f"{root} 不是處理好的檢討包")
    manifest = read_json(back / MANIFEST)
    if manifest["audio"] != _file_hash(root / AUDIO):
        raise HandoffError(f"交回的和 {root.name} 不是同一場（比賽音檔不同）")

    # 先全部讀完、比完，再開始寫
    writes: dict[str, Any] = {}
    for name, label in EDITABLE.items():
        if not (back / name).is_file():
            r.warnings.append(f"交回的資料夾沒有 {name}，{label}維持這邊的")
            continue
        theirs, mine = read_json(back / name), read_json(root / name)
        if not isinstance(theirs, dict) or REQUIRED_KEY[name] not in theirs:
            raise HandoffError(f"交回的 {name} 格式不對")
        theirs_hash, mine_hash, sent = content_hash(theirs), content_hash(mine), manifest["files"][name]
        if theirs_hash in (sent, mine_hash):
            continue
        if mine_hash != sent:
            r.warnings.append(f"{label}兩邊都改過，保留這邊的（教練的版本在交回的 {name}）")
            continue
        writes[name] = theirs
        r.edited.append(label)

    copy: list[str] = []
    if (back / "comments.json").is_file():
        merged, copy = _merge_comments(_comments(root), back, manifest["comments"], r)
        if copy:
            writes["comments.json"] = {"schema": 1, "comments": merged}
    elif manifest["comments"]:
        r.warnings.append("交回的資料夾沒有 comments.json，意見維持這邊的")

    if not writes:
        return r
    r.backup = pkg.work / f"before-receive-{datetime.now():%Y%m%d-%H%M%S-%f}"
    r.backup.mkdir(parents=True)
    for name in writes:
        if (root / name).exists():
            shutil.copy2(root / name, r.backup / name)
    # 錄音先到位，再改清單：中途失敗時清單不會指到不存在的檔案
    for file in copy:
        (root / file).parent.mkdir(exist_ok=True)
        shutil.copyfile(back / file, root / file)
    for name, data in writes.items():
        write_json(root / name, data)
    return r
