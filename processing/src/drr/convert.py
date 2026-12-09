"""轉檔：練習賽紀錄 → 語音辨識用的 wav、檢討台播放用的 m4a。錄影只取聲音。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from .package import Package

ASR_WAV = "asr.wav"  # 16 kHz 單聲道，語音辨識用（放 work/）
PLAYBACK = "audio.m4a"  # 檢討台播放用（放檢討包根目錄）


def probe_duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout
    return float(json.loads(out)["format"]["duration"])


def convert(pkg: Package, source: Path, force: bool = False) -> None:
    pkg.work.mkdir(parents=True, exist_ok=True)
    asr = pkg.work / ASR_WAV
    play = pkg.root / PLAYBACK
    if force or not asr.exists():
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(source), "-vn", "-ac", "1", "-ar", "16000",
             "-c:a", "pcm_s16le", str(asr)],
            check=True,
        )
    if force or not play.exists():
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(source), "-vn", "-ac", "1", "-ar", "48000",
             "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(play)],
            check=True,
        )
