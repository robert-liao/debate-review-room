"""產生合成的範例檢討包（說明文件截圖用）。內容全是虛構的，不含任何真實練習賽。

用法：uv run python tools/make_demo.py [輸出資料夾，預設 ../data/packages/範例]
需要 ffmpeg；教練意見的錄音用 macOS 的 say 產生。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from drr.align import build_timeline_data, stage_seconds
from drr.package import load_format, write_json

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "../data/packages/範例")
FMT = load_format("xuxi")
TOPIC = "城市應該全面禁止燃油機車（合成範例）"

LINES = {
    "speech": ["謝謝主席，各位好", "我方認為這個政策利大於弊", "首先看空氣品質的改善", "其次是長期的健康成本",
               "對方可能會說轉換成本太高", "但補助與分期可以解決這個問題", "所以我方堅定認為應該推動", "謝謝"],
    "cross": ["對方辯友你好，先確認一下", "你方認為轉換成本由誰負擔", "由政府補助和使用者共同負擔", "那補助的錢從哪裡來",
              "可以從空污費和燃料稅來", "所以你承認會增加稅負嗎", "短期會，但長期健康支出會下降", "好，下一個問題"],
    "free": ["對方一直說成本，但不算健康代價嗎", "我方算了，數字在申論裡", "那偏鄉沒有充電站怎麼辦",
             "所以我方主張分區分階段", "分階段就不是全面禁止了", "全面是目標，分階段是方法", "時間快到了，我方最後補充一點"],
}
ANNOUNCE = {
    "pro1": "接下來有請正方一辯申論", "con1": "接下來是反方一辯申論", "pro2": "有請正方二辯申論",
    "con2": "有請反方二辯申論", "proSum": "有請正方一辯小結", "conSum": "有請反方一辯小結",
    "freeDebate": "接下來進入自由辯論，由正方先開始", "conClosing": "有請反方三辯結辯", "proClosing": "最後有請正方三辯結辯",
}
COMMENTS = [
    ("這裡的判準可以先講清楚，再進數據。", "pro1", 50),
    ("第二個問題太長了，直接問結論比較有力。", "conCx1", 70),
    ("自由辯論被追問偏鄉時，可以回到申論的分階段方案。", "freeDebate", 120),
]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    segs, t = [], 20.0
    starts = {}
    for st in FMT["stages"]:
        if st["id"] in ANNOUNCE:
            segs.append({"start": t, "end": t + 3, "text": ANNOUNCE[st["id"]]})
            t += 6
        else:
            t += 25  # 沒有宣告，只有停頓（質詢常這樣）
        starts[st["id"]] = t
        lines = LINES[st["type"] if st["type"] in LINES else "speech"]
        end = t + stage_seconds(st) - 8
        k = 0
        while t < end:
            segs.append({"start": round(t, 1), "end": round(t + 7, 1), "text": lines[k % len(lines)]})
            t += 8
            k += 1
        t += 15
    duration = t + 30

    write_json(OUT / "match.json", {"schema": 1, "format": "xuxi", "source": "合成範例", "date": "",
                                     "topic": TOPIC, "teams": {"pro": "甲隊", "con": "乙隊"}})
    write_json(OUT / "transcript.json", {"model": "合成", "processingSeconds": 0, "segments": segs})
    tl = build_timeline_data(segs, FMT, duration)
    # 自由辯論的換邊：每 25 秒換一次
    for st in tl["stages"]:
        if st["type"] == "free":
            st["turns"] = [{"start": round(x, 1), "side": "pro" if i % 2 == 0 else "con", "basis": "voice"}
                           for i, x in enumerate(range(int(st["start"]), int(st["end"]), 25))]
    write_json(OUT / "timeline.json", tl)

    # 播放用的靜音音檔
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
                    "-t", str(duration), "-c:a", "aac", "-b:a", "32k", str(OUT / "audio.m4a")], check=True)

    # 教練意見：用 say 產生合成語音
    (OUT / "comments").mkdir(exist_ok=True)
    comments = []
    for i, (text, sid, offset) in enumerate(COMMENTS, 1):
        cid = f"c-demo-{i}"
        aiff, m4a = OUT / "comments" / f"{cid}.aiff", OUT / "comments" / f"{cid}.m4a"
        subprocess.run(["say", "-v", "Meijia", "-o", str(aiff), text], check=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(aiff), str(m4a)], check=True)
        aiff.unlink()
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                    "default=nw=1:nk=1", str(m4a)], capture_output=True, text=True).stdout)
        comments.append({"id": cid, "time": round(starts[sid] + offset, 1), "file": f"comments/{cid}.m4a",
                         "duration": round(dur, 2), "text": text, "createdAt": "2026-01-01T00:00:00Z"})
    write_json(OUT / "comments.json", {"schema": 1, "comments": comments})
    print(f"已產生 {OUT}：{len(tl['stages'])} 個環節、{len(comments)} 則教練意見、長度 {duration / 60:.0f} 分鐘")


if __name__ == "__main__":
    main()
