"""量「誰在講」：自由辯論的持方和標準答案（計時器上哪一方的時鐘在跑）比，質詢看標了多少、問答怎麼分。

用法：uv run python tools/evaluate_speakers.py <檢討包> [自由辯論標準答案.json]
標準答案是時鐘區間的清單：[{"start": 秒, "end": 秒, "side": "pro"|"con"}, ...]
只印數字。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def seg_at(segs: list[dict], t: float) -> dict | None:
    for s in segs:
        if s["start"] <= t < s["end"]:
            return s
    return None


def main() -> None:
    pkg = Path(sys.argv[1])
    tl = json.load(open(pkg / "timeline.json", encoding="utf-8"))
    segs = json.load(open(pkg / "transcript.json", encoding="utf-8"))["segments"]

    def in_stage(st: dict) -> list[dict]:
        return [s for s in segs if st["start"] <= s["start"] < st["end"]]

    for st in tl["stages"]:
        if st["type"] == "cross":
            ss = in_stage(st)
            codes = [f'{x["side"]}{x["position"]}' for x in st["speakers"]]
            labeled = [s for s in ss if s.get("speaker")]
            asker = sum(1 for s in labeled if s["speaker"] == codes[0])
            answer = sum(1 for s in labeled if s["speaker"] == codes[1])
            switches = sum(1 for a, b in zip(labeled, labeled[1:]) if a["speaker"] != b["speaker"])
            print(f"  質詢 {st['id']:<8} 標了 {len(labeled)}/{len(ss)} 句；問方 {asker}、答方 {answer}；換人 {switches} 次")
        elif st["type"] == "free":
            ss = in_stage(st)
            labeled = [s for s in ss if s.get("speaker")]
            by_pos = sum(1 for s in labeled if s["speaker"][-1].isdigit())
            print(f"  自由辯論    標了 {len(labeled)}/{len(ss)} 句（其中標到辯位 {by_pos} 句）")

    corrected = sum(1 for s in segs if "asrText" in s)
    print(f"  字幕校正 {corrected}/{len(segs)} 句")

    if len(sys.argv) > 2:
        truth = json.load(open(sys.argv[2], encoding="utf-8"))
        total = covered = correct = 0
        for r in truth:
            t = r["start"] + 0.5
            while t < r["end"]:
                total += 1
                s = seg_at(segs, t)
                if s and s.get("speaker", "")[:3] in ("pro", "con"):
                    covered += 1
                    correct += s["speaker"][:3] == r["side"]
                t += 1.0
        if total:
            print(f"  自由辯論持方（對時鐘）：有標的秒數 {covered}/{total}；其中正確 {correct}/{covered}"
                  f"（{correct / max(covered, 1):.1%}）")


if __name__ == "__main__":
    main()
