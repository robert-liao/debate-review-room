"""標準答案工具：用 macOS Vision 讀錄影畫面上的計時器文字。

每秒一格的畫面（ffmpeg fps=1 輸出的 00001.jpg…）→ 每格辨識到的文字與位置。
只在技術驗證用；輸出放 data/（git 忽略）。

用法：uv run --group groundtruth python tools/ocr_frames.py <畫面資料夾> <輸出.json>
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import Quartz
import Vision
from Foundation import NSURL


def ocr(path: Path) -> list[dict]:
    url = NSURL.fileURLWithPath_(str(path))
    src = Quartz.CGImageSourceCreateWithURL(url, None)
    img = Quartz.CGImageSourceCreateImageAtIndex(src, 0, None)
    req = Vision.VNRecognizeTextRequest.alloc().init()
    req.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
    req.setRecognitionLanguages_(["zh-Hant", "en-US"])
    req.setUsesLanguageCorrection_(False)
    handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(img, None)
    handler.performRequests_error_([req], None)
    out = []
    for obs in req.results() or []:
        cand = obs.topCandidates_(1)[0]
        box = obs.boundingBox()  # 0～1，原點在左下
        out.append({
            "text": str(cand.string()),
            "x": round(box.origin.x, 4),
            "y": round(1 - box.origin.y - box.size.height, 4),
            "w": round(box.size.width, 4),
            "h": round(box.size.height, 4),
        })
    return out


def main() -> None:
    frames_dir, out_path = Path(sys.argv[1]), Path(sys.argv[2])
    files = sorted(frames_dir.glob("*.jpg"))
    result = []
    for i, f in enumerate(files):
        result.append({"t": int(f.stem) - 1, "items": ocr(f)})
        if i % 300 == 0:
            print(f"{i}/{len(files)}", flush=True)
    out_path.write_text(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
