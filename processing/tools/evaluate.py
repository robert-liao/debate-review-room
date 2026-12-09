"""比對 timeline.json 與標準答案：環節起點誤差 5 秒內的比例。

標準答案格式（放 data/，git 忽略）：
{"starts": {"con1": 16.5, ...}, "recordingStartsAfter": ["pro1", ...]}

用法：uv run python tools/evaluate.py <timeline.json> <標準答案.json>
只印數字，不印逐字稿內容。
"""

from __future__ import annotations

import json
import sys

TOLERANCE = 5.0


def evaluate(timeline: dict, truth: dict) -> dict:
    got = {s["id"]: s for s in timeline["stages"]}
    rows = []
    for sid, t in truth["starts"].items():
        st = got.get(sid)
        err = None if st is None else st["start"] - t
        rows.append({"id": sid, "truth": t, "got": st and st["start"], "error": err,
                     "basis": st and st["basis"], "needsReview": st and st["needsReview"]})
    ok = sum(1 for r in rows if r["error"] is not None and abs(r["error"]) <= TOLERANCE)
    expected_missing = set(truth.get("recordingStartsAfter", [])) | set(truth.get("recordingEndsBefore", []))
    wrongly_present = [sid for sid in expected_missing if sid in got]
    return {
        "within5s": ok,
        "total": len(rows),
        "ratio": round(ok / len(rows), 3) if rows else None,
        "notRecordedExpected": sorted(expected_missing),
        "notRecordedGot": timeline.get("notRecorded", []),
        "wronglyPresent": wrongly_present,
        "rows": rows,
    }


def main() -> None:
    tl = json.load(open(sys.argv[1], encoding="utf-8"))
    truth = json.load(open(sys.argv[2], encoding="utf-8"))
    r = evaluate(tl, truth)
    for row in r["rows"]:
        err = "—" if row["error"] is None else f"{row['error']:+7.1f}s"
        print(f"{row['id']:<12}{err:>10}  {row['basis'] or '':<13}{'待確認' if row['needsReview'] else ''}")
    print(f"誤差 {TOLERANCE:.0f} 秒內：{r['within5s']}/{r['total']}（{r['ratio']:.0%}）")
    print(f"沒錄到的環節：應為 {r['notRecordedExpected']}，結果 {r['notRecordedGot']}")


if __name__ == "__main__":
    main()
