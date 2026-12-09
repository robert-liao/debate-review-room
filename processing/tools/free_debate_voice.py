"""第 2 層實驗：自由辯論此刻是哪一方，用聲紋比對。

1. 從每位辯士單獨發言的環節（申論、小結、結辯）取聲音樣本，算聲紋。
2. 自由辯論切成短窗，每窗找最像的辯士，取他的持方。
3. 平滑：雙方輪流發言，用兩個狀態的 Viterbi 加上換邊的代價。
4. 和標準答案（錄影計時器：哪一方的時鐘在倒數）逐秒比對。

用法：uv run --group voice python tools/free_debate_voice.py <檢討包> <標準答案.json>
只印數字。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

SR = 16000
WIN, HOP = 2.0, 0.5  # 秒
SAMPLE_SECONDS = 60.0  # 每位辯士取多少秒當樣本
SWITCH_COST = 4.0  # Viterbi 換邊的代價


def load_model():
    from speechbrain.inference.speaker import EncoderClassifier

    return EncoderClassifier.from_hparams(
        source="speechbrain/spkrec-ecapa-voxceleb",
        savedir=str(Path.home() / ".cache" / "drr" / "spkrec-ecapa-voxceleb"),
    )


def embed(model, wav: np.ndarray) -> np.ndarray:
    with torch.no_grad():
        e = model.encode_batch(torch.from_numpy(wav).float().unsqueeze(0)).squeeze().cpu().numpy()
    return e / (np.linalg.norm(e) + 1e-9)


def windows(model, wav: np.ndarray, start: float, end: float, segments: list[dict]):
    """start～end 之間有語音（逐字稿有句子）的短窗聲紋。"""
    out = []
    t = start
    while t + WIN <= end:
        mid = t + WIN / 2
        if any(s["start"] <= mid <= s["end"] for s in segments):
            chunk = wav[int(t * SR):int((t + WIN) * SR)]
            out.append((mid, embed(model, chunk)))
        t += HOP
    return out


def main() -> None:
    pkg = Path(sys.argv[1])
    truth = json.load(open(sys.argv[2], encoding="utf-8"))
    tl = json.load(open(pkg / "timeline.json", encoding="utf-8"))
    segs = json.load(open(pkg / "transcript.json", encoding="utf-8"))["segments"]
    wav, sr = sf.read(pkg / "work" / "asr.wav", dtype="float32")
    assert sr == SR
    model = load_model()

    # 1. 聲音樣本：每位辯士的單獨發言（環節開頭 10 秒後，取 SAMPLE_SECONDS 秒）
    speakers: dict[tuple[str, int], list[np.ndarray]] = {}
    for st in tl["stages"]:
        if st["type"] != "speech" or not st["speakers"]:
            continue
        sp = st["speakers"][0]
        key = (sp["side"], sp["position"])
        a = st["start"] + 10
        b = min(st["end"], a + SAMPLE_SECONDS)
        speakers.setdefault(key, []).extend(e for _, e in windows(model, wav, a, b, segs))
    centroids = {k: np.mean(v, axis=0) / np.linalg.norm(np.mean(v, axis=0)) for k, v in speakers.items() if v}
    print("聲音樣本：", ", ".join(f"{s}{p}({len(speakers[(s, p)])})" for s, p in sorted(centroids)))

    # 2. 自由辯論每個短窗最像誰
    free = next(s for s in tl["stages"] if s["type"] == "free")
    ws = windows(model, wav, free["start"], free["end"], segs)
    keys = sorted(centroids)
    sims = np.array([[float(e @ centroids[k]) for k in keys] for _, e in ws])
    side_score = np.stack([
        sims[:, [i for i, k in enumerate(keys) if k[0] == side]].max(axis=1) for side in ("pro", "con")
    ], axis=1)  # 每窗：最像的正方辯士、最像的反方辯士

    # 3. Viterbi 平滑
    n = len(ws)
    emit = side_score * 10  # 放大差距
    dp = np.zeros((n, 2))
    back = np.zeros((n, 2), dtype=int)
    dp[0] = emit[0]
    for i in range(1, n):
        for s in range(2):
            stay, switch = dp[i - 1, s], dp[i - 1, 1 - s] - SWITCH_COST
            back[i, s] = s if stay >= switch else 1 - s
            dp[i, s] = max(stay, switch) + emit[i, s]
    path = [int(np.argmax(dp[-1]))]
    for i in range(n - 1, 0, -1):
        path.append(back[i, path[-1]])
    path.reverse()
    raw = [int(np.argmax(r)) for r in side_score]

    # 4. 和標準答案逐秒比：時鐘在倒數的那一方
    turns = truth.get("freeTurns", [])
    runs = json.load(open(sys.argv[3], encoding="utf-8")) if len(sys.argv) > 3 else None

    def truth_side(t: float) -> str | None:
        src = runs if runs else turns
        for r in src:
            if r["start"] <= t <= r.get("end", r["start"]):
                return r["side"]
        return None

    names = ("pro", "con")
    total = ok_raw = ok_smooth = 0
    for (t, _), r, p in zip(ws, raw, path):
        ts = truth_side(t)
        if ts is None:
            continue
        total += 1
        ok_raw += names[r] == ts
        ok_smooth += names[p] == ts
    print(f"自由辯論 {n} 個短窗，有標準答案的 {total} 個")
    print(f"持方正確（逐窗）：{ok_raw / total:.1%}")
    print(f"持方正確（平滑後）：{ok_smooth / total:.1%}")
    switches = sum(1 for a, b in zip(path, path[1:]) if a != b)
    print(f"平滑後換邊次數：{switches}")


if __name__ == "__main__":
    main()
