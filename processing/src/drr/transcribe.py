"""語音轉文字：MLX Whisper，每句附時間，轉成台灣正體。"""

from __future__ import annotations

import time
from pathlib import Path

from opencc import OpenCC

from .convert import ASR_WAV
from .package import Package, write_json

MODELS = {
    "turbo": "mlx-community/whisper-large-v3-turbo",
    "large": "mlx-community/whisper-large-v3-mlx",
}
DEFAULT_MODEL = "turbo"

_s2tw = OpenCC("s2twp")


# Whisper 在靜音時常見的幻覺：影片頻道式的結語、字幕來源說明
HALLUCINATION_PHRASES = ["點贊", "打賞", "字幕由", "字幕提供", "Amara", "明鏡與點點"]
REPEAT_MIN = 3  # 同一句連續出現幾次以上算幻覺，只留第一句


def clean_segments(segments: list[dict]) -> tuple[list[dict], int]:
    """過濾語音辨識幻覺。回傳（過濾後的句子, 刪掉幾句）。"""
    out: list[dict] = []
    i = 0
    while i < len(segments):
        j = i
        text = segments[i]["text"].strip()
        while j + 1 < len(segments) and segments[j + 1]["text"].strip() == text:
            j += 1
        out.append(segments[i])
        if j - i + 1 < REPEAT_MIN:
            out.extend(segments[i + 1:j + 1])
        i = j + 1
    out = [s for s in out if not any(p in s["text"] for p in HALLUCINATION_PHRASES)]
    return out, len(segments) - len(out)


def build_prompt(match: dict, fmt: dict) -> str:
    """給 Whisper 的提示：辯題、隊名、賽制用語。用正體中文，也引導輸出正體。"""
    parts = [f"這是一場{fmt['name']}辯論練習賽。"]
    if match.get("topic"):
        parts.append(f"辯題：{match['topic']}。")
    teams = match.get("teams") or {}
    if teams.get("pro"):
        parts.append(f"正方：{teams['pro']}。")
    if teams.get("con"):
        parts.append(f"反方：{teams['con']}。")
    titles = "、".join(s["title"] for s in fmt["stages"][:4])
    parts.append(f"環節有{titles}、小結、自由辯論、結辯。接下來有請正方一辯申論。")
    return "".join(parts)


def transcribe(pkg: Package, model: str = DEFAULT_MODEL, out_name: str = "transcript.json") -> dict:
    import mlx_whisper  # 載入慢，用到才載

    match, fmt = pkg.match(), pkg.format()
    prompt = build_prompt(match, fmt)
    started = time.time()
    result = mlx_whisper.transcribe(
        str(pkg.work / ASR_WAV),
        path_or_hf_repo=MODELS.get(model, model),
        language="zh",
        initial_prompt=prompt,
        condition_on_previous_text=False,
        word_timestamps=True,  # hallucination_silence_threshold 需要
        hallucination_silence_threshold=2.0,
        no_speech_threshold=0.6,
        verbose=False,
    )
    elapsed = time.time() - started
    segments = []
    for seg in result["segments"]:
        text = _s2tw.convert(seg["text"].strip())
        if not text:
            continue
        segments.append({
            "start": round(seg["start"], 2),
            "end": round(seg["end"], 2),
            "text": text,
        })
    segments, removed = clean_segments(segments)
    data = {
        "model": MODELS.get(model, model),
        "processingSeconds": round(elapsed, 1),
        "removedHallucinations": removed,
        "segments": segments,
    }
    write_json(pkg.root / out_name, data)
    return data


def transcribe_comments(pkg: Package, model: str = DEFAULT_MODEL, force: bool = False) -> int:
    """把教練意見的錄音轉成文字，寫回 comments.json。回傳處理了幾則。"""
    import mlx_whisper

    from .package import read_json

    path = pkg.root / "comments.json"
    if not path.exists():
        return 0
    data = read_json(path)
    done = 0
    for c in data.get("comments", []):
        if c.get("text") and not force:
            continue
        result = mlx_whisper.transcribe(
            str(pkg.root / c["file"]),
            path_or_hf_repo=MODELS.get(model, model),
            language="zh",
            initial_prompt="以下是辯論教練對練習賽的檢討意見。",
            condition_on_previous_text=False,
            verbose=None,
        )
        c["text"] = _s2tw.convert("".join(s["text"].strip() for s in result["segments"]))
        done += 1
    write_json(path, data)
    return done


def clean_transcript(pkg: Package) -> int:
    """已經做好的檢討包：過濾逐字稿的幻覺，原檔備份到 work/transcript.raw.json。"""
    from .package import read_json

    path = pkg.root / "transcript.json"
    data = read_json(path)
    backup = pkg.work / "transcript.raw.json"
    if not backup.exists():
        write_json(backup, data)
    data["segments"], removed = clean_segments(data["segments"])
    data["removedHallucinations"] = data.get("removedHallucinations", 0) + removed
    write_json(path, data)
    return removed
