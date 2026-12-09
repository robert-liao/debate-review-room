"""標準答案工具：往上數的計時器（分:秒:百分秒）。

輸入是 ocr_frames.py 的輸出。找出每段時鐘往上數的區間：開始時間（當下時間減掉時鐘讀數）、
結束時間、當時的模式名稱。畫面上有兩個時鐘（自由辯論雙方各一）時，依左右分開。

用法：uv run python tools/timer_runs_up.py <ocr.json> [--json 輸出.json]
"""

from __future__ import annotations

import json
import re
import sys

CLOCK = re.compile(r"(\d{2})[:：.](\d{2})[:：.](\d{2})")
MODE = re.compile(r"(申|質|答|自由|辯論|結辯|小結|準備|立論)")
TOL = 3  # 秒：讀數和「開始時間＋經過時間」差多少以內算同一段


def parse(items: list[dict]) -> tuple[list[tuple[float, int]], str]:
    clocks, mode = [], ""
    for it in items:
        text = it["text"].replace(" ", "")
        m = CLOCK.search(text)
        if m and it["h"] > 0.05:
            clocks.append((it["x"], int(m.group(1)) * 60 + int(m.group(2))))
        elif MODE.search(text) and len(text) <= 6 and "計時" not in text:
            mode = text
    return sorted(clocks), mode


def runs(frames: list[dict]) -> list[dict]:
    open_runs: list[dict] = []  # 進行中：{"lane", "origin", "last_t", "last_v", "mode"}
    done: list[dict] = []
    for f in frames:
        t = f["t"]
        clocks, mode = parse(f["items"])
        lanes = ["single"] if len(clocks) == 1 else ["left", "right"][: len(clocks)]
        for lane, (_, v) in zip(lanes, clocks):
            origin = t - v  # 這個時鐘從 0 開始的時間
            cur = next((r for r in open_runs if r["lane"] == lane and abs(r["origin"] - origin) <= TOL), None)
            if cur:
                if v > cur["last_v"]:
                    cur["last_t"], cur["last_v"] = t, v
                    cur["mode"] = mode or cur["mode"]
                    cur["moving"] = True
            else:
                open_runs.append({"lane": lane, "origin": origin, "first_t": t, "last_t": t,
                                  "last_v": v, "mode": mode, "moving": False})
        # 太久沒更新的收掉
        for r in [r for r in open_runs if t - r["last_t"] > 20]:
            open_runs.remove(r)
            done.append(r)
    done.extend(open_runs)
    out = [{"lane": r["lane"], "start": round(r["origin"], 1), "end": r["last_t"],
            "length": r["last_v"], "mode": r["mode"]}
           for r in done if r["moving"] and r["last_v"] >= 10]
    return sorted(out, key=lambda r: r["start"])


def main() -> None:
    rs = runs(json.load(open(sys.argv[1], encoding="utf-8")))
    f = lambda s: f"{int(s // 60)}:{int(s % 60):02d}"
    for r in rs:
        print(f"{f(r['start']):>6}–{f(r['end']):>6}  {r['lane']:<6} 數到 {f(r['length']):>5}  {r['mode']}")
    if "--json" in sys.argv:
        json.dump(rs, open(sys.argv[sys.argv.index("--json") + 1], "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
