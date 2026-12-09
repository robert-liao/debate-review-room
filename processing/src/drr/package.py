"""檢討包的讀寫。欄位定義見 docs/domain-model.md。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
FORMATS_DIR = REPO_ROOT / "formats"


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def load_format(format_id: str) -> dict:
    return read_json(FORMATS_DIR / f"{format_id}.json")


class Package:
    """一場練習賽的檢討包資料夾。處理中的暫存檔放在 work/（不給檢討台用）。"""

    def __init__(self, root: Path):
        self.root = Path(root)

    @property
    def match_path(self) -> Path:
        return self.root / "match.json"

    @property
    def work(self) -> Path:
        return self.root / "work"

    def match(self) -> dict:
        return read_json(self.match_path)

    def format(self) -> dict:
        return load_format(self.match()["format"])

    def exists(self) -> bool:
        return self.match_path.exists()
