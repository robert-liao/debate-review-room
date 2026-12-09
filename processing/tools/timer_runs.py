"""標準答案工具：從計時器畫面的文字辨識結果，找出正反方時鐘各自倒數的區間。

輸入是 ocr_frames.py 的輸出。每一格找出兩個 mm:ss（左邊正方、右邊反方）與環節標題，
時鐘數字變小就是在倒數。印出每段倒數：開始時間、哪一方、從幾秒倒到幾秒、當時的標題。
再由人（或代理）對照賽制順序，標成每個環節的起點。

用法：uv run python tools/timer_runs.py <ocr.json> [--json 輸出.json]
"""

from __future__ import annotations

import json
import re
import sys

CLOCK = re.compile(r"(\d{1,2})\s*[:：.]?\s*(\d{2})")
TITLE = re.compile(r"(立論|申論|質詢|小結|結辯|自由辯論|自由|準備|開場|總結|結論)")


def parse_frame(items: list[dict]) -> tuple[int | None, int | None, str]:
    clocks: list[tuple[float, int]] = []
    title = ""
    for it in items:
        text = it["text"].replace(" ", "")
        if TITLE.search(text) and len(text) <= 10:
            if not title or it["h"] > 0.02:
                title = text
        # 大字的時鐘（高度夠大）才算，排除按鈕上的小字
        if it["h"] < 0.06:
            continue
        found = list(CLOCK.finditer(text.replace("VS", " ")))
        for k, m in enumerate(found):
            mm, ss = int(m.group(1)), int(m.group(2))
            if ss >= 60 or mm > 9:
                continue
            # 同一個文字框裡有兩個時鐘（「03:30VS01:23」）：依出現順序估位置
            x = it["x"] + it["w"] * (k + 0.5) / max(len(found), 1)
            clocks.append((x, mm * 60 + ss))
    clocks.sort()
    if len(clocks) >= 2:
        return clocks[0][1], clocks[-1][1], title
    if len(clocks) == 1:
        # 只讀到一個：看在畫面左半還是右半（分享畫面大約佔左邊 75%）
        x, v = clocks[0]
        return (v, None, title) if x < 0.33 else (None, v, title)
    return None, None, title


def runs(frames: list[dict]) -> list[dict]:
    series = []
    for f in frames:
        pro, con, title = parse_frame(f["items"])
        series.append((f["t"], pro, con, title))
    out = []
    for side_i, side in ((1, "pro"), (2, "con")):
        vals = [(t, row[side_i], row[3]) for row in series for t in [row[0]] if row[side_i] is not None]
        cur = None
        for (t0, v0, _), (t1, v1, title) in zip(vals, vals[1:]):
            dropping = 0 < v0 - v1 <= (t1 - t0) + 2
            if dropping:
                if cur is None:
                    # t1 時已經倒了 v0 - v1 秒，所以大約在 t1 - (v0 - v1) 開始
                    cur = {"side": side, "start": t1 - (v0 - v1), "from": v0, "to": v1,
                           "end": t1, "title": title}
                else:
                    cur["to"], cur["end"] = v1, t1
            elif cur is not None and (v1 > v0 or t1 - cur["end"] > 5):
                out.append(cur)
                cur = None
        if cur:
            out.append(cur)
    # 太短的（文字辨識跳動）去掉
    out = [r for r in out if r["end"] - r["start"] >= 4]
    return sorted(out, key=lambda r: r["start"])


def main() -> None:
    frames = json.load(open(sys.argv[1], encoding="utf-8"))
    rs = runs(frames)
    f = lambda s: f"{int(s // 60)}:{int(s % 60):02d}"
    for r in rs:
        print(f"{f(r['start']):>6}–{f(r['end']):>6}  {r['side']}  {f(r['from'])}→{f(r['to'])}  {r['title']}")
    if "--json" in sys.argv:
        json.dump(rs, open(sys.argv[sys.argv.index("--json") + 1], "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
